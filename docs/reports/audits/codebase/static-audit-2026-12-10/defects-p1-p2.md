# Static audit 2026-12-10: defects rated P1 or P2

Part of the [whole-source static audit of 2026-12-10](../static-audit-2026-12-10.md), read at `5edeaf603`. The report explains the IDs, the ratings, the verdicts, the lines of an entry and what the lists do not cover. Entries are grouped by cut (the owning guides are in the heading) and sorted by rating. The first line of an entry is the ID, the rating after the check, the verdict and who gave it, the location, and the layers. The second line is the finder's own title, written before the check. This file holds the 196 kept findings that a finder filed as P1 or P2 and that Astra or Sol then traced in a worktree. "Refuter ran" and "Actor" are the refuter's own table cells: a cell that says "trace only" means that part was read, not run. "Evidence" is its deciding evidence and "Orchestrator" the orchestrator's note where it ran its own probe. Where the verdict is narrower, "Narrower" says what remains; that line, "Ran", "Preconditions" and "Note" were written by a third reader from the refuter's report.

## ASSETS (assets)

1 kept: 1 P1.

- **`ASSETS-DG-1`** · P1 · confirmed, narrower (Astra) · refuter `W1-astra-1` · `src/ts/storage/assetLifecycleClient.ts:129` · client/server
  - The Storage cleanup preview re-hosts an SVG candidate as a same-origin blob: URL typed image/svg+xml, so opening the preview in a new tab runs its script with the app origin and the owner's signing key, outside the asset route's sandbox CSP
  - Trigger: Import a stranger's v2 JSON card whose additionalAssets names x.svg (script inside); delete the character; after grace, Scan on Settings > Storage; open the SVG row's preview image in a new tab: the blob: document runs the script with the app origin and the IndexedDB key.
  - Refuter ran: Inert route/client probe; browser consequence trace only. Actor: Owner viewing third-party imported SVG.
  - Evidence: `assetLifecycleClient.ts:126–130`; `W1-assets.probe.test.ts`
  - Narrower: The refuter confirmed only that the preview blob keeps image/svg+xml without the route's sandbox CSP. Script running in a new tab with the app origin and key is inferred, not observed. To reach it, the asset must be unreferenced by every retention root past grace, the owner must run a manual Scan, and then open the preview image in a new tab.
  - Preconditions: The owner imports a third-party card that carries an SVG asset. Every retention root (character, versions, snapshots, chat history) must stop naming that asset and grace and file age must pass. The owner then runs Scan on Settings > Storage and deliberately opens the SVG preview image as a document in a new tab; showing the preview inline does not run script.

## BACKUPHUB (backup-sync-hub)

2 kept: 2 P2.

- **`BACKUPHUB-DG-1`** · P2 · confirmed, narrower (Sol) · refuter `W1-sol-r3` · `src/ts/drive/streamToFile.ts:31` · client
  - Every backup download is handed to a hidden frame and service worker served live from jimmywarting.github.io (streamsaver's default mitm), which receives the plaintext archive; when that origin cannot run, the download hangs under a wait with no Cancel
  - Trigger: On an https/localhost instance whose browser cannot reach jimmywarting.github.io: Settings > Backups > Save Backup Locally > YES. The third-party mitm frame never reads the stream, streamToFile.ts:41 never settles, the wait has no Cancel. Where it loads, that origin's worker gets the plaintext archive.
  - Refuter ran: Probe and source trace (browser untested). Actor: User exporting a backup in a browser using transferable streams with the helper blocked.
  - Evidence: `src/ts/drive/streamsaver-W1-sol-r3.probe.test.ts:151` and `src/ts/drive/streamToFile.ts:41`
  - Narrower: Confirmed: streaming downloads use StreamSaver's default helper on jimmywarting.github.io with no override or integrity check, and with transferable streams and a helper that never loads the write stalls under a wait with no Cancel. Not every download: Safari/WebKit and no-service-worker contexts use a local Blob fallback, and the non-transferable branch does not wait. Plaintext reaching the helper is trace only.
  - Ran: Probe ran the real local-backup action with installed StreamSaver and an inert iframe: second write pending after 100 ms, wait without Cancel; no browser run.
  - Preconditions: An ordinary user saves a backup (or exports chat history) on an HTTPS or localhost instance, in a browser with transferable streams and service workers, while browser or network policy blocks jimmywarting.github.io but allows the app.
- **`BACKUPHUB-DG-2`** · P2 · confirmed (Sol, then an orchestrator probe) · refuter `W1-sol-r2` · `server/src/data/upstream/risuSave.ts:96` · server
  - The legacy save decoder accepts msgpackr structured-clone references (ext 0x69/0x70) that upstream never writes, so a sub-kilobyte crafted backup decodes to a shared-reference DAG whose isUnset walk is exponential; the import worker spins and holds the import slot until the tab cancels
  - Trigger: Owner restores a stranger's upstream .bin whose raw legacy save is {characters:\[\], account:D40}, D_k={a:D_k-1, b:pointer to D_k-1} (ext 0x69/0x70, \<1 KB). reportRootFields -> isUnset walks 2^40 paths; worker never settles, import slot busy until Cancel.
  - Refuter ran: Trace only. Actor: Authenticated backup importer.
  - Evidence: `server/src/data/upstream/risuSave.ts:96`, `server/src/data/upstream/importDatabase.ts:493`
  - Orchestrator: Sol gave a trace only; the orchestrator's probe (refute/scratch/W1-sol-r2) reproduced it: shared reference decoded, conversion time over 2.5x per two levels.

## CBS1 (cbs-rendering/display, cbs-rendering/runtime, cbs-rendering/transforms)

5 kept: 5 P2.

- **`CBS1-D1-1`** · P2 · confirmed, narrower (Astra) · refuter `W3-astra-1` · `shared/cbs/registry.ts:1386` · client/server/shared
  - {{arrayassert}} lets a numeric index size its result with no CBS budget charge; a huge index stalls the server event loop or the tab, and a RangeError is swallowed so no limit fires
  - Trigger: Import a card whose editdisplay regex outputs {{arrayassert::\[\]::300000000::x}} (or put it in a greeting/description); opening the chat makes the server display transform (or tab pre-pass) build a 3e8-slot array: multi-second stall, RangeError swallowed, no CBS limit fires.
  - Refuter ran: Probe with scaled work policy; large stalls trace only. Actor: Owner loading a card or editing a script.
  - Evidence: `shared/cbs/registry.ts:1386`; serializer receives 49 slots before the limit error
  - Narrower: Confirmed: {{arrayassert}} grows and serializes an index-sized array before any CBS charge, which comes only after the callback returns. Not shown: the stall or the RangeError at large sizes, and 'no limit fires' is too strong because the parse's wall-clock check (evaluator.ts:732) still applies; a successful result can be cached rather than rerun.
  - Ran: Real transform route and worker probe with the work limit scaled to 160 saw a 49-slot array serialized before the limit error; huge-index stalls, RangeError and timing are trace only.
  - Preconditions: The owner imports or writes a card whose display regex, greeting or script contains {{arrayassert}} with a very large index, then opens the chat; ordinary small indices work, so it needs crafted or mistaken content.
- **`CBS1-D2-1`** · P2 · confirmed, narrower (Astra) · refuter `W3-astra-1` · `shared/cbs/registry.ts:1297` · client/server/shared
  - {{objectassert::\[\]::length::N}} sets a parsed array's length from an argument and JSON-serializes it with no CBS budget charge; a huge N stalls the server event loop or the tab, and the RangeError is swallowed so no limit fires (sibling of CBS1-D1-1)
  - Trigger: Imported card with an editdisplay regex out "{{objectassert::\[\]::length::300000000}}"; each row's POST /api/transform runs CBS on the main thread: parseDict("\[\]") is an Array, dict.length="3e8", JSON.stringify walks 3e8 holes, RangeError swallowed by matcher.
  - Refuter ran: Probe with scaled work policy; large stalls trace only. Actor: Owner loading a card or editing a script.
  - Evidence: `shared/cbs/registry.ts:1297`; serializer receives 48 slots before the limit error
  - Narrower: Confirmed: {{objectassert}} accepts a parsed array, sets its length from the argument and serializes it before the post-return CBS charge; a guard in arrayassert alone would not cover it. Not shown: the stall or RangeError at large sizes; the parse's wall-clock check (evaluator.ts:732) still applies, and success caching limits the claimed repetition.
  - Ran: The same scaled-limit (160) route and worker probe saw an empty array given length 48 serialized before the limit error; large-array stall, RangeError and heap use are trace only.
  - Preconditions: The owner imports or writes a card whose display regex or script passes an array with a huge length to {{objectassert}}, then opens the chat; ordinary dictionary use does not grow arrays, so it needs crafted or mistaken content.
- **`CBS1-D2-2`** · P2 · confirmed, narrower (Astra) · refuter `W3-astra-1` · `shared/cbs/registry.ts:1322` · client/server/shared
  - {{element}} returns a raw non-string leaf (number, boolean, object, array); the evaluator then dereferences mc.var and throws a TypeError out of the whole parse instead of answering the value or leaving the call literal
  - Trigger: Greeting or message with {{element::{"hp":100}::hp}} (or {{ele::{{getvar::stats}}::hp}}): Chat.svelte \$effect.pre display pre-pass -> risuChatParserForDisplay rethrows the TypeError (no svelte:boundary); server transform target fails non-permanently and retries.
  - Refuter ran: Probe under unchanged production policy. Actor: Card author or owner reading JSON data.
  - Evidence: `shared/cbs/evaluator.ts:1013`; four leaf types fail; regex-only control succeeds
  - Narrower: Confirmed: {{element}} returning a truthy number, boolean, object or array makes the evaluator throw a TypeError and fails the transform target. Falsy leaves return the text "null"; an ordinary regex replacement catches the error and keeps the old text (regex.ts:293); a hydrating partial chat absorbs the rejection (Chat.svelte:1516); a whole-screen crash was not shown.
  - Ran: Real stored Lua editDisplay handlers returning four leaf types failed the transform target with the TypeError under production limits; the client pre-pass rethrow and mount failure are trace only.
  - Preconditions: A card author or owner writes a JSON status display that reads a numeric, boolean or container value with {{element}} in a greeting, message or Lua display edit; valid but niche template use, recurring on each evaluation.
- **`CBS1-D3-1`** · P2 · confirmed, narrower (Astra) · refuter `W3-astra-1` · `server/src/prompt/transform.ts:880` · client/server/shared
  - A display target that reaches its own per-template CBS budget (work or time) is answered retryable, so the tab re-requests it every 5-60 s round, forever while mounted, and the server re-spends the budget on its main thread each time
  - Trigger: Import a card whose editdisplay regex outputs {{rollp::99999999d6}} (or {{dice::99999999d6}}). Open its chat: each row's POST /api/transform hits the CBS limit and gets {ok:false} without permanent, and retry rounds repeat the server stall every \<=60 s.
  - Refuter ran: Scaled work-limit route probe + six simulated retry rounds. Actor: Owner viewing a card with a deterministic over-budget script.
  - Evidence: `server/src/prompt/transform.ts:880`; two retryable failures; `retry.json`
  - Narrower: Confirmed for deterministic per-template work-limit failures: the CBS reason is lost in the fatal wrapper (bindings.ts:707), so the reply lacks permanent and a mounted, visible message row retries with no attempt ceiling. Not covered: wall-time failures, which can vary between runs, and greetings, which skip this retry loop; the finder's seconds-per-minute figures were not established.
  - Ran: Two route requests at a work limit scaled to 160 failed without permanent; six fake-timer rounds of the recovery module kept rescheduling; live repetition and CPU cost are trace only.
  - Preconditions: The owner opens a chat whose imported or self-written display script deterministically exceeds the per-template work budget, and keeps that message row mounted and visible; repetition stops when the row is hidden, unmounted or later succeeds.
- **`CBS1-DG-1`** · P2 · confirmed (Astra) · refuter `W3-astra-1` · `server/src/prompt/transform.ts:880` · client/server
  - A display trigger over the per-target 100,000-effect limit (TriggerEffectLimitError) is answered retryable, so the tab re-requests the row every retry round while mounted and the server re-runs up to 100,000 effects per row each time (sibling of CBS1-D3-1)
  - Trigger: Import a card whose display trigger is v2LoopNTimes 1000000 + v2SetVar + v2EndIndent(endOfLoop). Open its chat: each row's editdisplay transform fails with "more than 100000 trigger effects" and no permanent, so every 5-60 s retry round re-runs it.
  - Refuter ran: Scaled effect-limit route probe + six simulated retry rounds. Actor: Owner viewing a card with an over-limit display trigger.
  - Evidence: `server/src/prompt/transform.ts:815`, `:880`; fresh per-target effect count

## CBS2 (cbs-rendering, cbs-rendering/display, cbs-rendering/runtime, cbs-rendering/transforms)

10 kept: 2 P1, 8 P2.

- **`CBS2-D1-1`** · P1 · confirmed (Astra) · refuter `W3-astra-r4` · `src/ts/parser/parser.svelte.ts:1633` · client
  - Style restoration replaces a sanitized SVG \<style> with an HTML \<style>, so its CSS text is serialized raw and re-parses as live markup (stored XSS)
  - Trigger: Import a card whose extensions.risuai.backgroundHTML is \<svg>\<style>a{x:&lt;img src=x onerror=alert(1)&gt;}\</svg> and open its chat: BackgroundDom → ParseMarkdown back → trimMarkdown → {@html} runs onerror. A message works too if the CSS uses @layer
  - Refuter ran: Probe: mounted background in local Chrome; supporting code trace. Actor: Author of an imported card; reader opens its chat.
  - Evidence: `parser.svelte.ts:1633`; `pnpm exec node scratch-review/W3-astra-r4/browser-probe.mjs` produced a live image handler and ran the harmless marker
  - Preconditions: A user imports a stranger's character card whose backgroundHTML carries the crafted SVG style and opens its chat. Nothing else is needed: no setting, and the app page has no active CSP. Ordinary cards without such markup are not affected.
- **`CBS2-D3-2`** · P1 (filed as P2) · confirmed, narrower (Astra) · refuter `W3-astra-r1` · `src/ts/parser/partialEdit.ts:440` · client
  - Partial-edit anchor stage pairs the first earlier occurrence of a block's opening with the block's end, so the single match spans every paragraph between; block delete confirms straight away and empties them (sibling of CBS2-D1-4)
  - Trigger: Block edit on; message 'She smiled softly and turned...\\n\\nRain...\\n\\nShe smiled softly, \*glancing at him\*, and poured the tea.'; hover 3rd paragraph, delete: anchor range \[0,len\] conf 0.81, preview starts alike; confirm saves newData "".
  - Refuter ran: probe. Actor: User confirming partial delete on a stored message.
  - Evidence: Mounted controller deletes all three paragraphs; `setMessageText` accepts the empty text
  - Narrower: This affects stored messages only, with block partial edit on, and only after the user confirms. In the refuter's run the confirmation preview showed the whole range to be removed, so a user who reads it can cancel. The over-wide range is then saved as the message text.
  - Preconditions: The user has turned on the opt-in block partial edit and hovers a paragraph of a stored message (not the greeting). That paragraph contains markdown emphasis and opens with the same characters as an earlier paragraph. The user clicks delete and confirms the dialog, whose preview shows the over-wide range.
- **`CBS2-D1-2`** · P2 · confirmed (Astra, then an orchestrator probe) · refuter `W3-astra-r1` · `src/ts/parser/parser.svelte.ts:1503` · client
  - Unclosed \<style / \<Thoughts> openers make every render scan quadratically (noteRenderText, encodeStyle, parseThoughtsAndTools) and freeze the tab
  - Trigger: Import a card whose greeting is "\<style>".repeat(30000) or "\<Thoughts>".repeat(20000) and open the chat: each render runs 6-8 O(k\*N) regex scans on the UI thread, so the tab freezes and freezes again on every remount or reload
  - Refuter ran: trace only for availability; small reachability probe passed. Actor: User displaying imported content or model output.
  - Evidence: `parser.svelte.ts:1503`; parser probe did not measure growth or a freeze
  - Orchestrator: Astra showed reachability with one tag. The orchestrator's probe (refute/scratch/W3-orch) measured ParseMarkdown at 11.3/47.0/177.4 ms for 1,000/2,000/4,000 unclosed \<style> openers and 563.9/2227.8/8869.0 ms for 1,000/2,000/4,000 unclosed \<Thoughts> openers (four times per doubling; 40 KB of \<Thoughts> already takes 8.9 s per render in the test runtime).
- **`CBS2-D2-1`** · P2 · confirmed (Astra, then an orchestrator probe) · refuter `W3-astra-r1` · `src/ts/parser/parser.svelte.ts:331` · client
  - Unclosed \<pre-hljs-placeholder lang="..."> tags make the fence-placeholder match backtrack cubically and freeze the tab on every render (sibling of CBS2-D1-2; \<tool_call> at :1126 is a quadratic site of the same family)
  - Trigger: Import a card whose first_mes is '\<pre-hljs-placeholder lang="x">' repeated 2000 times (62 KB) and open its chat: ChatBody's ParseMarkdown reaches renderHighlightableMarkdown's placeholder match, which backtracks about 4e10 steps; the tab freezes on every render.
  - Refuter ran: trace only for availability; small reachability probe passed. Actor: User displaying imported content or model output.
  - Evidence: `parser.svelte.ts:331`; parser probe did not measure growth or a freeze
  - Orchestrator: Astra showed reachability with one tag. The orchestrator's probe (refute/scratch/W3-orch) measured ParseMarkdown at 2.6/16.5/126.1 ms for 100/200/400 unclosed placeholder openers (seven to eight times per doubling; control 0.5 ms). The candidate's 2,000 openers are extrapolated, not run.
- **`CBS2-D2-2`** · P2 · confirmed (Astra) · refuter `W3-astra-r1` · `src/ts/parser/parser.svelte.ts:564` · client
  - A module asset tuple without an extension named constructor/\_\_proto\_\_ makes resetAssetsCache throw, so every row of every chat using the module renders raw with an error alert (round-1 hypothesis 1, sibling of CBS2-D1-3)
  - Trigger: Import module JSON {"type":"risuModule","name":"m","id":"x","assets":\[\["Constructor","a"\]\]} and enable it; open any chat: getAssetSrc throws a TypeError in every asset pass, so every row shows raw text and alerts 'Error while parsing chat message'.
  - Refuter ran: probe. Actor: User importing and enabling a module.
  - Evidence: JSON import → enabled module → two plain-message renders reject; disabling restores rendering
- **`CBS2-D3-1`** · P2 · confirmed (Astra) · refuter `W3-astra-r1` · `src/ts/parser/parser.svelte.ts:558` · client
  - An asset or emotion name that is not a string (number/null from an imported card or module) makes resetAssetsCache throw, so every row of the character's chats renders raw with an error alert (sibling of CBS2-D2-2, not fixed by its direction)
  - Trigger: Import a v2 card JSON with extensions.risuai.additionalAssets \[\[1,"\<base64 png>","png"\]\] (or emotions \[\[1,...\]\], or v3 assets name:1); open its chat: getAssetSrc calls asset\[0\].toLocaleLowerCase() -> TypeError on every ParseMarkdown; greeting and all rows raw + alert.
  - Refuter ran: probe. Actor: User importing a card or enabling an imported module.
  - Evidence: Module and V2 card imports preserve numeric names; plain-message rendering rejects
- **`CBS2-D3-3`** · P2 · confirmed, narrower (Astra) · refuter `W3-astra-r4` · `src/ts/parser/parser.svelte.ts:165` · client
  - With hide-all-images on, the DOMPurify style-attribute hook's background regex backtracks cubically on a crafted style attribute, freezing the tab on every render (sibling of CBS2-D1-2/D2-1)
  - Trigger: Enable hideAllImages; import a card whose first_mes is '\<div style="' + 'background:url('.repeat(2000) + '">x\</div>' (30 KB); open the chat: trimMarkdown's sanitize runs /background:\\s\*\[^;\]\*url\\(\[^)\]\*\\)\[^;\]\*;?/gi, \~2.5\*k^3 steps.
  - Refuter ran: Probe: mounted chat row; supporting code trace. Actor: Content author; reader has Hide All Images enabled.
  - Evidence: `parser.svelte.ts:165`; 6 KB → 12 KB increased hook time 8.30×; completed-row cache avoided the hook on remount
  - Narrower: Confirmed: with Hide All Images on, the regex at parser.svelte.ts:165 grows superlinearly on a crafted background:url( attribute, taking 1.76 s at 12 KB on a first render. Narrower: unchanged remounts reuse the completed-row cache and skip it; cold loads, edits and cache misses still run it; the 30 KB multi-second freeze and an unresponsive-page prompt were not tested.
  - Ran: Mounted-ChatBody probe timed real line-165 replace: 211.72 ms at 6 KB, 1,757 ms at 12 KB (8.30x), zero calls on unchanged remounts or setting off; 30 KB not run.
  - Preconditions: A reader enables the opt-in Hide All Images setting (default off) and opens content, such as an imported card's greeting, carrying a crafted incomplete background:url( style attribute; ordinary short styles are unaffected.
- **`CBS2-DG-1`** · P2 · confirmed, narrower (Sol) · refuter `W3-sol-2` · `src/ts/parser/parser.svelte.ts:2039` · client
  - A chat background with any {{ (asset macro, {{char}}) is torn down and rebuilt on every message append: the {#await} drops to its empty pending branch, so the background blanks and its music, video, iframe and animations restart twice per turn
  - Trigger: Card backgroundHTML with {{char}} or an asset macro plus \<audio autoplay loop>; open chat; send a message. appendMessage changes message.length, BackgroundDom's await block reruns, Svelte commits the null pending branch after a microtask and destroys the old DOM.
  - Refuter ran: probe. Actor: Chat user with a CBS-bearing background.
  - Evidence: `pnpm --silent test:agent src/lib/ChatScreens/BackgroundDom.append.probe.test.ts --no-rerun` passed both the removal and plain-background checks.
  - Narrower: Confirmed: when a message is appended, a CBS-bearing background drops to the empty pending branch and is replaced with a new DOM node, so its mounted state is lost; a plain background keeps its node. Not measured: exactly two flashes per turn, flash duration, and actual audio, video or animation restarts in a browser.
  - Ran: In Happy DOM, the real BackgroundDom, parser and chat store removed a macro background's audio node on one append and mounted a new one; paint and playback were not measured.
  - Preconditions: A user opens a chat whose card background contains any {{ macro (even {{char}}) and a message is appended to that chat; ordinary for templated backgrounds, and the restart matters when the background holds media, iframes or animation.
- **`CBS2-DG-2`** · P2 · confirmed (Sol, then an orchestrator probe) · refuter `W3-sol-2` · `src/ts/parser/parser.svelte.ts:1797` · client
  - scopeCss hands untrusted chat CSS to css-tools 4.4.4, whose @import/@charset/@namespace regex backtracks exponentially, so a few dozen characters in a message \<style> freeze the tab on every render
  - Trigger: Greeting with \<style>@import followed by \~50 colons and an unclosed quote. trimMarkdown -> restoreStyles -> decodeStyleContent -> scopeCss -> css.parse -> M() regex: the ambiguous :?\[^;'"\] alternative gives Fibonacci(N) backtracking paths.
  - Refuter ran: trace only. Actor: User opening a third-party card.
  - Evidence: `src/ts/parser/parser.svelte.ts:1797` confirms the synchronous parse. The benign probe verifies parser reachability.
  - Orchestrator: Sol showed reachability with ordinary CSS. The orchestrator's probe (refute/scratch/W3-orch) measured trimMarkdownSharingStyles of a greeting style '@import' + N colons + one quote at 57.8/370.9/2526.5 ms for N = 30/34/38 (about 6.5 times per four more colons). A 47-character style takes 2.5 s; the candidate's 50 colons are extrapolated, not run.
- **`CBS2-DG-3`** · P2 · confirmed, narrower (Sol, then an orchestrator probe) · refuter `W3-sol-2` · `src/ts/parser/parser.svelte.ts:262` · client
  - \$\$...\$\$ from a message is rendered by KaTeX with the default maxExpand (1000 expansions, not tokens), so one macro whose body is the size of the message expands to about 1000 times the input and freezes or crashes the tab on every render
  - Trigger: Greeting with one \$\$ block: \\def a macro whose body is a long run of letters, then invoke it 999 times. renderMarkdown -> katex.renderToString builds m\*B tokens and MathML; no length cap, maxExpand or maxSize set.
  - Refuter ran: trace only. Actor: User viewing a greeting or message with math.
  - Evidence: `src/ts/parser/parser.svelte.ts:262` uses the default limits. The benign probe excludes background mode.
  - Orchestrator: Sol showed reachability with ordinary math. The orchestrator's probe (refute/scratch/W3-orch) measured one \$\$ block with a macro of N letters called 999 times: 2,060 characters in, 501,737 out in 178.6 ms (N=50); 2,210 in, 2,000,387 out in 668.6 ms (N=200). Linear in the body, output 240 to 900 times the input, no cap. Narrower: a freeze or crash at a message-sized body is extrapolated, not run.
  - Narrower: Confirmed: KaTeX runs with default limits and no length cap, so one \$\$ macro called 999 times multiplies its body into output 240 to 900 times the input, linear in the body. A freeze or crash at a message-sized body was not run; the largest probe (200 letters) took 669 ms. Background mode does not render math.
  - Ran: Sol's ordinary-math probe showed reachability in chat and translation modes; the orchestrator's probe rendered 2,060 and 2,210 characters into 0.5 M and 2.0 M characters in 179 and 669 ms.
  - Preconditions: A user opens a chat whose greeting, message or translated reply holds a crafted \$\$ block that defines a macro and calls it hundreds of times; this needs deliberately crafted third-party content, not ordinary math.

## CHARS1 (characters-modules)

7 kept: 1 P1, 6 P2.

- **`CHARS1-D1-1`** · P1 (filed as P2) · confirmed (Astra) · refuter `W4-astra-1` · `src/lib/SideBars/CharConfig.svelte:1218` · client/server
  - Regex import writes back a customscript snapshot taken before the file dialog, reverting changes that arrived meanwhile, even on Cancel
  - Trigger: Two clients: tab A opens CharConfig Scripts > regex import; while the file dialog is open, tab B edits the same character's regex scripts; tab A cancels (or imports a file). Tab A writes its pre-dialog customscript snapshot via updateCharacter, deleting B's change on the server.
  - Refuter ran: probe. Actor: Owner editing the same character on two clients.
  - Evidence: `CharConfig.regexRace.probe.test.ts`: 2 passed; `CharConfig.svelte:1218`
  - Preconditions: The owner edits the same character's regex scripts on another tab or device while this tab's regex-import file dialog is open. Cancel or picking a file then writes back the pre-dialog list. It matters only when one character is edited on more than one client, not on every import. The probe was a component and store probe plus a server-acceptance check, not two running browsers.
- **`CHARS1-D1-2`** · P2 · confirmed (Astra) · refuter `W4-astra-1` · `src/lib/Setting/Pages/Module/ModuleMenu.svelte:195` · client/server/shared
  - Module lorebook file import appends entries raw (no upgradeLorebook): a null entry breaks every send with the module active and its lorebook tab; old entries stay unconverted
  - Trigger: Edit an active module > Lorebook tab > import a .json file {"type":"risu","data":\[null\]} (or old entries using activationPercent/@@end). Entries are pushed raw; server activateLore throws on null at every send with the module active; old entries keep wrong activation.
  - Refuter ran: probe. Actor: Owner importing third-party or old lore.
  - Evidence: `ModuleMenu.svelte:195`; import and stored-consumer probes pass
- **`CHARS1-D1-3`** · P2 · confirmed (Sol) · refuter `W4-sol-1` · `src/lib/ChatScreens/AssetInput.svelte:86` · client
  - In a version-pinned chat the sticker + appends picked files to the head's card while the picker lists the snapshot's; the stickers never appear or resolve in that chat
  - Trigger: Merge an updated card with the default 'keep chats on previous card', open an old (now pinned) chat, open stickers, click + and pick images: rows go to the head's additionalAssets, the picker lists the snapshot's, and the stickers never show or resolve there.
  - Refuter ran: probe. Actor: Owner adding a sticker in a pinned chat.
  - Evidence: `AssetInput.svelte:86`, :103
- **`CHARS1-D2-1`** · P2 · confirmed (Astra) · refuter `W4-astra-1` · `src/lib/Setting/Pages/Module/ModuleMenu.svelte:371` · client/server
  - Regex file import in the module (and character, CharConfig.svelte:1218-1219) editor stores the file's rows unchecked: a null row makes every send with that module active (or of that character) fail at the script stage
  - Trigger: Import regex file {"type":"regex","data":\[null\]} from the module editor's Regex tab (or the character's Scripts tab). The row is stored as is; every send with the module active (or of that character) throws at server/src/prompt/scripts.ts:266 (null.type), and the editor cannot render the row to delete it.
  - Refuter ran: probe. Actor: Owner importing third-party regex.
  - Evidence: `scripts.ts:266`; both imported sources reach the failing processor
- **`CHARS1-D3-1`** · P2 · confirmed (Astra) · refuter `W4-astra-1` · `src/lib/SideBars/CharConfig.svelte:247` · client/server
  - Make main passes the snapshot label unescaped as alertSelect's display line; a label with \|\| shifts the buttons, so 'Keep existing chats (recommended)' sends pinUnpinnedChats:false and moves every unpinned chat to the old card, and 'Move' does nothing
  - Trigger: Import a card with character_version '1.0\|\|b'; merge an update into it keeping the default label; share tab, Make main on that snapshot, click 'Keep existing chats (recommended)': AlertComp answers '1', so the chats follow the old card.
  - Refuter ran: probe. Actor: Owner using an imported or typed version label.
  - Evidence: `AlertComp.svelte:534`; Keep returns `1` and leaves the chat unpinned
- **`CHARS1-DG-1`** · P2 · confirmed (Astra) · refuter `W4-astra-1` · `src/lib/SideBars/CharConfig.svelte:2004` · client/server
  - "Convert to module" pushes the converted module without the store's shape check; a non-string name (or non-list customscript/triggerscript) from a card makes the server refuse every later write of the whole modules record, and a non-string name breaks the module catalog render
  - Trigger: Import a card with data.name 7 (or extensions.risuai.customScripts {}); open it from the sidebar, advanced tab, click Convert to module. Server refuses the modules record (one alert); later module edits and deletes are refused silently; the module catalog throws on render.
  - Refuter ran: probe. Actor: Owner converting an imported card.
  - Evidence: `CharConfig.svelte:2004`; conversion, repeated refusal and Discard reproduced
- **`CHARS1-DG-2`** · P2 · confirmed, narrower (Astra, then an orchestrator probe) · refuter `W4-astra-2` · `shared/moduleImport.ts:99` · client/server/shared
  - decodeModuleMain bounds only the main record's bytes, not its entry count; a crafted 64 MiB main record of empty asset entries is parsed, copied and serialized synchronously on the server: estimated seconds of event-loop stall and \~2 GB heap (OOM on small hosts)
  - Trigger: Import a stranger's .risum whose 64 MiB main record is {"type":"risuModule","module":{"assets":\[\[\],\[\],...\]}} (\~22M entries, no records). Tab and server both parse it; the server parses, copies and serializes every entry synchronously: seconds of stall, \~2 GB heap.
  - Refuter ran: trace only. Actor: Third-party module author; authenticated importer.
  - Evidence: No independent count guard at `shared/moduleImport.ts:99`; stall/OOM estimates not tested
  - Orchestrator: Astra traced the path and found no count limit, and ran no growth case. The orchestrator's probe (refute/scratch/W4-orch) ran the route's synchronous steps (decodeModuleMain, the asset copy, the key scan, the result line) on a main record of N empty asset entries: 227/403/1053 ms in total and 82/83/168 MB of heap held for N = 1/2/4 million (3/6/12 MB records). The 64 MiB cap admits about 22 million entries. Narrower: the stall of several seconds and the heap of 1 GB or more at the cap are extrapolated from that growth, not run; the finder's \~2 GB and an out-of-memory exit are not measured.
  - Narrower: Confirmed: nothing limits the asset entry count apart from the 64 MiB main-record byte cap, and the route's synchronous steps grow with it (1053 ms and 168 MB heap at 4 million entries). The multi-second stall and 1 GB-plus heap at the cap (\~22 million) are extrapolated; \~2 GB and an out-of-memory exit were not measured.
  - Ran: The orchestrator ran the route's synchronous steps on 1, 2 and 4 million empty entries: 227/403/1053 ms, 82/83/168 MB heap; Astra traced; no full upload ran.
  - Preconditions: An authenticated user imports a third party's crafted .risum whose main record nears 64 MiB of empty asset entries; the tab parses it before upload, and that large-file path was not measured; needs a deliberately crafted file.

## CHARS2 (characters-modules)

4 kept: 2 P1, 2 P2.

- **`CHARS2-D1-1`** · P1 (filed as P2) · confirmed (Sol) · refuter `W4-sol-1` · `src/ts/characters.ts:331` · client
  - "Hide Persona Name" HTML chat export masks the character's name in message bodies and leaves the persona's name in them
  - Trigger: Chat with persona 'Alice' where a reply says 'Good morning, Alice. Bob is here.' -> Export chat -> HTML File or HTML Embed -> 'Hide Persona Name'. Body exports as 'Good morning, Alice. ××× is here.': persona kept, character masked (also inside words/markup; an empty name garbles every body).
  - Refuter ran: probe. Actor: Owner using Hide Persona Name before sharing HTML.
  - Evidence: `characters.ts:319`, :331-333
  - Preconditions: The owner exports a chat as HTML File or HTML Embed with 'Hide Persona Name' chosen, and a message or greeting contains the persona's name (or text that matches the character's name). It happens on every such export.
  - Note: HTML File mode also embeds the whole chat as JSON (the .idat block at characters.ts:428). So the original text, persona name included, stays in the file even after the body masking is fixed.
- **`CHARS2-D2-2`** · P1 (filed as P2) · confirmed, narrower (Astra) · refuter `W4-astra-2` · `src/ts/process/modules.ts:984` · client/server
  - Apply Module copies a module's triggers into the character, where they run with the character's lowLevelAccess; a module refused access (or never asking) gains it without a question
  - Trigger: Own a character with lowLevelAccess on. Import a stranger's .risum whose trigger runs a low-level effect (flag unset, or answered Import without access). Editor > Apply Module > pick it: triggers are pushed into the character and the server grants them its access.
  - Refuter ran: trace only. Actor: Third-party module author; owner applying a module to a privileged character.
  - Evidence: Permission provenance lost at `src/ts/process/modules.ts:984`; runtime ownership at `server/src/prompt/triggers.ts:462`
  - Orchestrator: Astra's verdict was by trace. The orchestrator's probes (refute/scratch/W4-orch) cover both halves. Browser: with a module stored with lowLevelAccess false and a character that has the grant, applyModule copied the module's trigger (v2RunLLM, v2SendAIprompt) into the character with no access question or confirmation, and the server's character record held it after a sync. Server: in the trigger runtime that same entry made no request as a module trigger without access (control) and made the request and set sendAIprompt as a trigger of a character with the grant. Preconditions: the owner chooses Apply Module, and the character already has low-level access.
  - Narrower: Confirmed: the copied triggers run with the character's grant (the orchestrator's probe saw the gated request and send effects run). The finder's examples of what such a trigger then does (a network call from Lua, persona changes) were not run.
  - Preconditions: The owner already has a character with low-level access, imports a third-party module that was refused access (or never asked for it), and explicitly chooses Editor > Apply Module on that character. A character without the grant is not affected.
- **`CHARS2-D1-4`** · P2 · confirmed, narrower (Astra) · refuter `W4-astra-2` · `src/ts/characterCards.ts:1413` · client/server
  - A card's non-string name is stored as is, and the catalog sort then throws for every character, so the grid catalog and mobile character list stop rendering
  - Trigger: Import a stranger's v2/v3 card (JSON/PNG/CharX/Realm) with data.name = 7 (or {} / \[\]). It is stored unchecked (client and server); with any second character, GridCatalog/MobileCharacters run sortAndFilterCharacters, whose comparator calls name.toLocaleLowerCase() and throws.
  - Refuter ran: probe. Actor: Third-party card author; importer.
  - Evidence: Imported value persisted; all four catalog sorts throw. `src/ts/W4-astra-2-cards.probe.test.ts`
  - Narrower: Confirmed: a non-string data.name is stored on client and server, and the catalog sort throws in all four modes whenever the bad character and a second one are both in the result. The separate mobile outage does not hold: MobileCharacters is the catalog's Simple view. A lone character or a filter excluding it avoids the throw.
  - Ran: Probe imported a V3 JSON card named 7 through the product import entry, read both stored records, and saw every sort mode throw; PNG/CharX/Realm and browser rendering were not run.
  - Preconditions: A user imports a third-party card whose data.name is a number, object or array and has at least one other character in the catalog view; needs an off-spec card, then every catalog render.
- **`CHARS2-D2-1`** · P2 · confirmed, narrower (Astra) · refuter `W4-astra-2` · `src/ts/characterCards.ts:1437` · client/server
  - A card's non-string creator_notes is stored as is; the catalog's List view, and its Trash view once that character is trashed, throw in parseMultilangString on every render, blocking restore of every trashed character until the 3-day purge
  - Trigger: Import a stranger's V2/V3 card (JSON/PNG/CharX/Realm) with data.creator_notes = 7 (or {}, \[\], true). It is stored unchecked; Catalog List (and Trash once it is trashed) call parseMultilangString(char.creatorNotes), whose data.replace throws a TypeError on every render.
  - Refuter ran: probe. Actor: Third-party card author; importer.
  - Evidence: List and Trash throw; filtering permits another trash row. `src/ts/W4-astra-2-cards.probe.test.ts`
  - Narrower: Confirmed: a non-string creator_notes is stored, and the catalog List view, and Trash once that character is trashed, throw whenever its row renders. Restore is not blocked: a Search that filters out the bad row lets other trashed characters show Restore and Delete; the 3-day retention is not a forced wait, and the notes can be retyped in the editor.
  - Ran: Probe imported a card with creator_notes 7, clicked List and Trash in GridCatalog and saw replace errors; Search "C" rendered the clean trashed row; its buttons were not clicked.
  - Preconditions: A user imports a third-party card whose creator_notes is a number, object, array or boolean, then opens the catalog List view, or Trash after trashing that character; needs an off-spec card.

## CHATSTORE2 (chat-store)

1 kept: 1 P1.

- **`CHATSTORE2-D1-1`** · P1 (filed as P2) · confirmed (Sol) · `src/ts/storage/messageEditorDrafts.svelte.ts:125` · client
  - An unsaved message or stored-translation editor draft is discarded when the held chat window moves off its message (jump, send tail, eviction reload), not only on deletion
  - Trigger: Open a chat longer than its initial window, edit a message (leave it open or Cancel with changes), jump via search/bookmark to a message outside the window, then jump back: the typed text is gone. Same via a send from a detached window, or eviction then reopen.
  - Evidence: typed draft is dropped when its message leaves the held window
  - Preconditions: A user editing a message (or a stored translation with its editor left open, since translation Cancel discards on purpose) in a chat longer than its initial window moves the window off that message before saving. The window moves on a jump to a far search or bookmark hit, a send from a detached window, or an eviction after opening enough other chats.

## DIAG1 (diagnostics)

1 kept: 1 P2.

- **`DIAG1-DG-1`** · P2 · confirmed, narrower (Sol) · refuter `W1-sol-s-1` · `server/src/diagnostics/journal.ts:1481` · server
  - Every 4xx answer, unauthenticated misses included, is journaled with no bound, so a network caller evicts the owner's events from the 300-event ring and drives the events/ cap until every day file, today's included, is deleted
  - Trigger: Public instance; a caller with no JWT sends GET /x-\<n> (any miss, 404) repeatedly. After 300 the owner's events leave the ring that GET /api/diagnostics and reports read; after \~737k (64 MiB cap) deleteOldest unlinks every day file, today's included.
  - Refuter ran: Trace only. Actor: Unauthenticated caller on a public instance.
  - Evidence: Error responses enter the shared ring and can drive day-file pruning. HTTP middleware (`server/src/app.ts:905`), ring (`server/src/diagnostics/journal.ts:1451`), prune (`server/src/diagnostics/journal.ts:693`)
  - Orchestrator: Sol's verdict was by trace only. The orchestrator's probe (refute/scratch/W4-orch/W4-orch-diag1.probe.test.ts, written when the report was checked) sent 300 requests for missing paths with no token to the test server: all answered 404, and the owner's diagnostics read then returned 300 http events and no longer the server's boot event. Each such answer added 91 bytes to the day file, so the 64 MiB cap is about 737,000 of them. Not run: reaching the cap and the pruning of the day files, which stays by trace.
  - Narrower: Confirmed: unauthenticated 4xx answers enter the 300-event ring, so 300 of them evict the owner's events from diagnostics reads and reports. Deleting day files needs about 737,000 written lines to pass the 64 MiB cap and was not run; today's file goes only when it alone exceeds the cap. Request history and the job-failure summary are kept separately.
  - Ran: The orchestrator sent 300 tokenless misses to the test server: all 404, and the diagnostics read held 300 http events without the boot event; cap and pruning rest on trace.
  - Preconditions: The instance is reachable from a public network; any caller or routine scanner without a token sends requests that get 4xx answers: 300 for ring eviction, about 737,000 for disk pruning.

## GEN1 (server-generation)

3 kept: 3 P2.

- **`GEN1-D1-1`** · P2 · confirmed, narrower (Astra) · refuter `W1-astra-r1` · `server/src/jobs/generationJobs.ts:1343` · client/server
  - An oversized whole-chat/window recovery frame accepted on an empty queue becomes the backlog that terminates the socket on the next frame (stage, current reply, terminal, chunk), so attach, resync and takeover of a >4 MiB chat never recover and the tab reattaches in a loop
  - Trigger: Plugin-enabled tab (chatView=full), chat JSON >4 MiB, reply streaming; tab reloads / 2nd device follows / resync / takeover -> role frame, whole chat (admitted, queue empty), then stage/current frame sees bufferedAmount\~5 MiB -> ws.terminate; tab reattaches forever.
  - Refuter ran: probe (bounded transport stand-in). Actor: Authenticated owner following a large full-view chat.
  - Evidence: `server/src/jobs/generationJobs.ts:1343`; buffer probe: 3 passed
  - Narrower: Confirmed: after an oversized whole-chat frame is admitted on an empty queue, the next stage or current-reply frame terminates the socket while that write is pending (attach and resync). Repeated failure needs a held revision still behind storage; otherwise the second attach succeeds with a patch. The endless reattach loop and takeover effects were not shown.
  - Ran: Probe via the real registry and upgrade entry, substituting a 4 MiB + 1 snapshot size and a stand-in pending write, saw termination; no large chat or browser was run.
  - Preconditions: An authenticated owner reloads, follows from a second device, or resyncs a chat whose full snapshot exceeds 4 MiB (typically a plugin-enabled full view) while a reply is streaming and the large write is still pending.
- **`GEN1-D3-1`** · P2 · confirmed, narrower (Astra) · refuter `W1-astra-r8` · `server/src/jobs/generationJobs.ts:3539` · server
  - The raw upgrade socket has no error listener while handleUpgrade awaits authorize; a connection reset inside that await raises an unhandled error event and the server process exits
  - Trigger: Send a job-socket upgrade with a token of a registered key (wrong signature is enough), then TCP-reset; if the reset is read while subtle.verify (auth.ts:189) is pending, ECONNRESET is emitted with no listener and Node exits.
  - Refuter ran: probe (guard gap); process exit trace only. Actor: Authenticated browser during a connection failure.
  - Evidence: `generationJobs.ts:3539`; socket probe: 1 passed
  - Narrower: Confirmed: while handleUpgrade awaits authorization the raw upgrade socket has no error listener, so a socket error then has no handler. Reset, unhandled error event and process exit were not reproduced; the overlap's likelihood is unmeasured, and neither an unauthenticated (wrong-signature) trigger nor a repeatable outage is claimed.
  - Ran: A loopback handshake through the real upgrade dispatcher with a valid token saw zero raw-socket error listeners, then a 404; no reset was sent, so process exit is trace only.
  - Preconditions: A signed-in browser's job-socket connection must reset or error exactly while the server awaits signature verification; this needs a transport failure overlapping a short window, with unmeasured likelihood on a public host.
- **`GEN1-DG-1`** · P2 · confirmed (Astra) · refuter `W1-astra-r1` · `server/src/jobs/generationJobs.ts:2443` · client/server
  - A forced end during an in-place reroll on a delayed Echo model leaves the reply blank, the durable chatRerollAttempts row live, and every later in-place reroll of the chat refused until restart
  - Trigger: Echo model with Echo Delay 10 s; press Reroll on the last reply (in place), then Stop within 5 s of the request starting. Abort grace (5 s) finalizes first; runner's rollback is refused; reply stays blank, chatRerollAttempts row stays, next in-place reroll of the chat fails until restart.
  - Refuter ran: probe (real API, runner, Echo and store). Actor: Owner stopping an in-place Echo reroll.
  - Evidence: `server/src/llm/request.ts:1213`, `server/src/jobs/generationJobs.ts:2443`; Echo probe: 2 passed

## GEN2 (server-generation)

1 kept: 1 P2.

- **`GEN2-D1-1`** · P2 · confirmed, narrower (Sol) · `server/src/jobs/runSetup.ts:472` · server
  - A non-privileged trigger's self-calling /trigger nests to the 100,000-effect limit (the 10-level cap restarts at each level), and every level keeps three chat copies and a card copy, so the server runs out of heap first
  - Trigger: Import a card (no low-level grant) with manual trigger 'go' = v2Command '/trigger go', started by a start trigger or the composer. On an ordinary chat (\~200 x 1 KB), each level costs \~1 MB of heap (runSetup.ts:427/434/437, triggers.ts:236/479), so Node runs out of heap within seconds.
  - Evidence: copy growth per nested trigger measured; heap exhaustion not run
  - Narrower: Confirmed: /trigger from a trigger without low-level grant re-enters the manual runner without carrying depth, so the depth check does not bound it, and clone work grows with each nesting. The shared effect limit, cancellation and job watchdog still apply; the \~1 MB per level and heap exhaustion were not shown.
  - Ran: Probe ran a three-trigger manual chain through the real job route: 14 whole-chat and 3 card clones versus 2 and 1 for one; depth gap and heap effect trace only.
  - Preconditions: A user runs a card (imported or self-authored, no low-level grant) whose manual trigger issues /trigger to itself, started from the composer or by a start trigger on send; it needs that pattern, from a crafted card or authoring mistake.

## GEN3 (server-generation)

6 kept: 6 P2.

- **`GEN3-D1-1`** · P2 · confirmed (Astra, then an orchestrator probe) · refuter `W1-astra-r2` · `server/src/prompt/triggers.ts:1220` · server
  - A card trigger's v2SetCharAt (and v2SetArrayVar, :1535) index is unbounded, so one effect builds a sparse array of up to 2^32 slots and join/JSON.stringify walks it on the server main thread
  - Trigger: Import a card whose start/output/input/display trigger has v2SetCharAt with index "4294967294" (no lowLevelAccess needed, in safeSubset); send or open the chat. runOnCopy -> runTrigger -> join over \~4.3e9 slots stalls every request on the instance.
  - Refuter ran: trace only. Actor: Author of an imported card/module used by a signed-in user.
  - Evidence: `server/src/prompt/triggers.ts:1212`, `:1523`, `:633`
  - Orchestrator: Astra traced reachability but did not run a probe (its own caution). The orchestrator's probe (refute/scratch/W1-astra-r2) measured one v2SetCharAt effect at 7.6/54.8/530.8 ms for index 2e5/2e6/2e7 (linear, about 26 ns per index, so about 110 s at the largest index); v2SetArrayVar stored 200,001 slots.
- **`GEN3-D1-2`** · P2 · confirmed, narrower (Astra, then an orchestrator probe) · refuter `W1-astra-r2` · `server/src/prompt/runner.ts:219` · server
  - With Remove Incomplete Sentences on, trimUntilPunctuation is quadratic in a trailing whitespace run and readReply runs it on every streamed chunk's cumulative text, holding the server event loop
  - Trigger: Owner enables removeIncompleteResponse with streaming; the provider answer has a word followed by a long space/newline run (degenerate output or a custom endpoint). Each chunk's trim costs O(k^2) via s.trim() per removed char (runner.ts:2775, :152).
  - Refuter ran: trace only. Actor: User enabling the setting; configured provider supplying reply text.
  - Evidence: `server/src/prompt/runner.ts:152`, `:219`, `:2775`; buffered qualification at `:2377`
  - Orchestrator: Astra traced reachability but did not run a probe. The orchestrator's probe measured trimUntilPunctuation at 3.9/13.0/55.7/194.5 ms for 4k/8k/16k/32k trailing spaces (quadratic). Needs Remove Incomplete Sentences on and a provider answer with a whitespace tail of tens of thousands of characters.
  - Narrower: Confirmed: trimUntilPunctuation is quadratic in a whitespace run after a non-punctuation character, measured at 195 ms for 32k spaces per call, and the streamed reader calls it once per decoded snapshot (not per token). Plain buffered replies are trimmed before it runs. Impact needs a whitespace tail of tens of thousands of characters; only the OpenAI-compatible stream was traced.
  - Ran: The orchestrator timed trimUntilPunctuation alone at 3.9/13.0/55.7/194.5 ms for 4k-32k trailing spaces; the streamed reply path and event-loop stall rest on Astra's trace.
  - Preconditions: The owner enables Remove Incomplete Sentences and streams (or uses Half Streaming), and the provider returns a word followed by tens of thousands of whitespace characters, which needs degenerate output or a custom endpoint.
- **`GEN3-D2-1`** · P2 · confirmed (Astra, then an orchestrator probe) · refuter `W1-astra-r2` · `server/src/prompt/triggers.ts:1469` · server
  - v2ConcatString in a v2LoopNTimes doubles a chat variable to 2^28 characters with no length charge; the server stores it (Lua caps the same write at 16 Mi, CBS at 10 M) and copies it on the main thread on every later touch of the chat
  - Trigger: Import a card whose start trigger is v2SetVar o="ab"; v2LoopNTimes 27; v2ConcatString(var o, var o -> o); v2EndIndent endOfLoop. Send once: \$o reaches 268,435,456 chars in 56 effects, is flushed into the chat's scriptstate via setChatVar/json_set, and each later load, write and clone of the chat repeats the copies.
  - Refuter ran: trace only. Actor: Card/module author; signed-in user running its live trigger.
  - Evidence: `server/src/prompt/triggers.ts:1469`; `server/src/lua/bindings.ts:679`; `server/src/data/chatStore.ts:3211`
  - Orchestrator: Astra traced reachability but did not run a probe. The orchestrator's probe stored a 2,097,152-character variable from a 20-pass v2ConcatString loop with no refusal (the Lua writer stops at 16 Mi characters, CBS at 10 M).
- **`GEN3-D3-1`** · P2 · confirmed, narrower (Astra) · refuter `W1-astra-r8` · `server/src/prompt/triggers.ts:903` · server
  - A privileged trigger's self-calling v2RunTrigger has no depth bound. Each level keeps its own deep copy of the card (:395) and of the chat (:479), so the server heap runs out long before the 100,000-effect limit the code and guide say ends the recursion. This is the sibling of GEN2-D1-1, which covers /trigger and leaves this path to this cut.
  - Trigger: Import a card with Low Level Access granted whose start trigger 'go' is \[v2RunTrigger target 'go'\], then send. Every nested level deep-copies the card and the chat, and one level costs one effect. Heap grows by card+chat per level, and Node aborts with heap OOM after a few thousand levels.
  - Refuter ran: probe (finite copy scaling); exhaustion trace only. Actor: Owner using a granted character with nested triggers.
  - Evidence: `triggers.ts:395`, `:479`, `:903`; trigger probe: 1 passed
  - Narrower: Confirmed: with Low Level Access granted, nested v2RunTrigger calls skip the depth check and each level clones the card (minus four asset/chat fields) and the chat, all held until the chain returns. Heap exhaustion, the few-thousand-levels figure and the size and time estimates were not measured; finite chains finish with nothing retained.
  - Ran: Probe sends ran trigger chains of depth 3 and 5, counting one card clone, chat clone and held observer per level; self-calls and heap exhaustion were not run.
  - Preconditions: The owner grants Low Level Access to an imported or self-made character whose triggers call each other in a deep or cyclic chain, then sends; small finite nesting is ordinary and not shown to fail.
- **`GEN3-D3-2`** · P2 · confirmed, narrower (Astra) · refuter `W1-astra-r6` · `server/src/prompt/triggers.ts:1784` · server
  - v2ModifyLorebookByIndex replaces {{slot}} with the entry's current text, so {{slot}}{{slot}} inside a v2LoopNTimes doubles a global lore entry on every pass, up to 2^28 characters. Each pass writes and publishes the whole character record, and no lore write path caps the content. This is the sibling of GEN3-D2-1 at the card sink: the doubling does not go through setVar.
  - Trigger: Import a card (no grant) with lore entry 'ab' and a start trigger: v2LoopNTimes 27 around v2ModifyLorebookByIndex index 0 with content '{{slot}}{{slot}}'. Send: 27 whole-card writes, ending with a stored 268,435,456-character lore entry.
  - Refuter ran: Trace only for unbounded growth; small route control passed. Actor: User running an imported card in an unpinned chat.
  - Evidence: `server/src/prompt/triggers.ts:1784`; `server/src/lua/bindings.ts:775`; route control persisted `abxy`
  - Narrower: Confirmed: v2ModifyLorebookByIndex substitutes {{slot}} with no length check and writes the whole record, and later effects read each accepted write. Narrower: only for a live, unpinned character in ordinary or manual runs (pinned or detached scopes refuse; display and request runs exclude it); the 2^28 size, stall, heap outcome and delivery to every tab were not measured.
  - Ran: Small route probe ran two manual lore edits on an unpinned character and stored 'abxy', so the second edit read the first write; doubling, size and stall are trace only.
  - Preconditions: A user imports a card (no low-level grant needed) whose trigger loops self-referential lore edits, then sends or runs it manually in an unpinned chat; ordinary cards do not do this, so it needs crafted content.
- **`GEN3-DG-1`** · P2 · confirmed, narrower (Astra, then an orchestrator probe) · refuter `W1-astra-r6` · `server/src/prompt/triggers.ts:1252` · server
  - A display trigger from an imported card or module doubles a temporary variable past V8's array limit and splits it with an empty delimiter; V8 aborts the whole server process on the chat's first render, with no send needed, and the server crash-loops while the chat stays open
  - Trigger: Import a card or module whose display trigger sets \$o='ab', loops v2ConcatString o=o+o 27 times (a temporary variable of 2^28 chars), then runs v2SplitString on o with an empty delimiter. Open its chat. The first editdisplay render makes V8 allocate a 2^28-element array, which is a fatal process abort.
  - Refuter ran: Trace only for impact; small route control passed. Actor: User rendering an imported card on a cache miss.
  - Evidence: `server/src/prompt/triggers.ts:1252`; control returned HTTP 200, with no native-abort evidence
  - Orchestrator: Astra traced the display path to triggers.ts:1252 with a small route probe but wrote 'refuted' because it did not run the size that ends the process. The orchestrator ran that one operation in a child process on Node 24.21.0: split('') of a 268,435,456-character string ends the process with 'Fatal JavaScript invalid size error' (exit 133), and a try/catch does not catch it (refute/scratch/W1-astra-r6/orchestrator-native-abort.md). Narrower: Astra found that greeting rows do not take part in the display retry rounds, so the repeated-crash account holds only for stored message rows.
  - Narrower: Confirmed: a display trigger reaches the unguarded split at triggers.ts:1252, and split('') of a 2^28-character string aborts Node 24.21.0 uncatchably. Narrower: evaluation runs only on a transform cache miss with a saved chat; greetings have no message id and skip display retries, so the crash-loop holds only for stored message rows; the module path is trace only.
  - Ran: Astra's route probe split a three-character display temporary (HTTP 200); the orchestrator ran the 2^28 split('') in a standalone Node child (exit 133); the in-server crash and crash-loop are trace.
  - Preconditions: A user imports a crafted card or module carrying this display trigger and opens its chat on a transform cache miss; no send or low-level grant is needed, and the abort takes down the shared server process.

## GLOBALAPI (global-api)

2 kept: 2 P2.

- **`GLOBALAPI-D2-1`** · P2 · confirmed (Sol) · refuter `W2-sol-1` · `src/ts/setting/translationSettingsData.ts:301` · client
  - Import translation cache passes \[".json"\] to this cut's selectFileByDom, whose filter compares bare extensions, so every chosen .json file is dropped and the import silently does nothing
  - Trigger: Settings > Translation (LLM translator) > Import translation cache, pick cache.json with 'Allow all in file select' off on a non-iOS browser: util.ts:182 \[".json"\].includes("json") is false, picker resolves \[\], onClick returns at :302 with no alert.
  - Refuter ran: probe. Actor: User restoring an LLM translation cache with extension filtering enabled.
  - Evidence: `src/ts/setting/translationSettingsData.ts:301`, `src/ts/util.ts:181`
- **`GLOBALAPI-D3-1`** · P2 · confirmed (Astra) · refuter `W2-astra-1` · `src/lib/SideBars/CharConfig.svelte:247` · client/server
  - "Make main version" passes the snapshot label unescaped as alertSelect's display; a label holding \|\| (by default an imported card's character_version) shifts the buttons, so "Keep existing chats (recommended)" answers "1" and moves every unpinned chat to the activated card
  - Trigger: Import a card whose character_version is "1.0\|\|beta"; snapshot it with the default label (merge dialog or another activation); click "Make main version" on it, then the recommended "Keep existing chats on the current card": alertSelect answers "1" and every unpinned chat moves.
  - Refuter ran: probe. Actor: Snapshot user or card author.
  - Evidence: `src/lib/SideBars/CharConfig.svelte:252`; mounted Keep emits false, server activation follows the changed head

## HISTORY (chat-history)

2 kept: 2 P2.

- **`HISTORY-D1-1`** · P2 · confirmed (Astra) · refuter `W1-astra-r7` · `server/src/data/chatHistoryFile/validate.ts:277` · server
  - The history file import refuses the server's own export when a capture's memory manifest has no `facts` key (all pre-2026-12-07 captures, and the reuse path keeps writing them)
  - Trigger: Server captured chats before 7de7717a5 (manifest without facts; examineChat's memory reuse path keeps re-writing it). Storage › Chat history › Export history, then Import history with that file: 400 invalidFile 'memory manifest: must list chunk hashes by captured record kind'.
  - Refuter ran: Probe: 2 passed. Actor: Owner importing history retained across upgrade.
  - Evidence: `server/src/data/chatHistoryFile/validate.ts:277`; app round trip returns 400
- **`HISTORY-D3-1`** · P2 · confirmed, narrower (Astra, then an orchestrator probe) · refuter `W1-astra-r7` · `server/src/data/chatHistoryFile/validate.ts:225` · server
  - The history file import's walk runs PRAGMA integrity_check before, and blind to, the uploaded file's schema, so the file's own CHECK constraints and index expressions run on every row: unbounded worker CPU and native memory outside the heap cap, not stoppable by cancel or shutdown
  - Trigger: Owner imports a crafted history file whose historyPages has CHECK (length(printf('%.\*c',900000000,'x'))>0) and many rows; integrity_check evaluates it per row in the worker: \~1 GB native per row outside the heap cap, hours of CPU; abort and shutdown cannot stop it (terminate waits).
  - Refuter ran: Trace only for availability; benign ordering probe passed. Actor: Authenticated importer of third-party content.
  - Evidence: `validate.ts:225,237`; probe establishes order only, not native cancellation or memory consequences
  - Orchestrator: Astra confirmed the order (integrity_check before the layout check) but wrote 'refuted' because it did not build a file with expressions. The orchestrator's probe (refute/scratch/W1-astra-r7/W1-orch-history-d3.probe.test.ts) measured validateChatHistoryFile on small files: plain 400 rows 0.8 ms, expression index 200 rows 243.5 ms and 400 rows 485.2 ms (linear in rows, cost per row set by the file's expression), all before the refusal. Narrower: a CHECK expression is not evaluated on the validator's read-only connection (400 rows 0.5 ms); whether worker.terminate() interrupts the native call was not measured.
  - Narrower: Confirmed: the import validator runs integrity_check before its layout check, and a file's index expressions are evaluated per row before refusal (cost linear in rows, set by the expression). Narrower: CHECK constraints are not evaluated on the read-only connection; the GB-per-row memory, hours of CPU, and cancel or shutdown being unable to stop it were not shown.
  - Ran: Astra's probe showed only the order on a normal file; the orchestrator measured expression-index files 243.5 ms/200 and 485.2 ms/400 rows, CHECK 0.5 ms/400; termination unmeasured.
  - Preconditions: The owner (an authenticated importer) chooses to import a crafted chat-history file from a third party that carries an expensive index expression and many rows; ordinary product exports contain no such expressions.

## HOST (self-host-server)

3 kept: 1 P1, 2 P2.

- **`HOST-D1-1`** · P1 · confirmed (Astra) · refuter `W1-astra-2` · `server/src/data/dataHealth.ts:273` · client/server
  - Data health counts trashed chats as dangling chat-order entries; repair_chat_orders drops them, so every later snapshot or v2 backup fails restore validation
  - Trigger: Owner trashes one of a character's chats, runs Settings > Storage > Data health scan (reports dangling_chat_order_entry), applies repair_chat_orders; any later snapshot restore or v2 backup import then fails: 'ids must list exactly the character's chats'.
  - Refuter ran: Probe: HTTP trash → repair → snapshot restore/native import. Actor: Owner using chat trash and Data health.
  - Evidence: `server/src/data/dataHealth.ts:274,411`; `server/src/data/chatStore.ts:4783`; data-health probe passed
  - Preconditions: The owner trashes one chat of a character that keeps another chat (trashing the last active chat is refused), runs the Data health scan and applies the repair_chat_orders action it offers. Every snapshot or native export taken after that is refused at restore while the shortened order row remains, and the post-repair scan reports nothing.
  - Note: No chat or message is erased. The repair drops the trashed chat's id from the order row, so new snapshots and native exports are refused at restore (400) until the order is fixed. The repair's own safety snapshot and earlier copies still restore.
- **`HOST-D1-2`** · P2 · confirmed, narrower (Astra) · refuter `W1-astra-2` · `server/src/routes/proxy.ts:61` · client/server
  - /proxy and /proxy2 pass upstream Set-Cookie through from the app's origin, letting a third-party URL fill the origin's cookie jar until Node answers 431 to every request
  - Trigger: Import a stranger's plugin with //@update-url https://attacker/p.js; opening Settings > Plugins fetches it via /proxy2; attacker answers with large Set-Cookie headers stored for the app origin; past 16 KiB of cookies Node answers 431 to every request, GET / included.
  - Refuter ran: Inert local header probe; browser effect specification only. Actor: Upstream service reached by owner’s client.
  - Evidence: `server/src/routes/proxy.ts:61,295,583`; header probe passed
  - Narrower: Confirmed: /proxy and /proxy2 forward an upstream Set-Cookie header under the app's origin (the hub proxy strips it). The 431 lockout was not shown: it depends on the browser accepting the cookies (syntax, domain, limits, eviction), on Node flags and on any front proxy, and no cookie build-up or failed request was reproduced. The plugin route also needs the owner's permission review.
  - Ran: A server probe with a loopback upstream sending an inert Set-Cookie saw /proxy and /proxy2 forward it and the hub proxy drop it; browser storage and the 431 rest on specifications.
  - Preconditions: An owner installs a reviewed plugin whose HTTPS update URL is on a hostile host (or reaches any proxied service) and opens Settings > Plugins; the lockout further needs browser-accepted cookies past Node's 16 KiB header limit.
- **`HOST-D2-1`** · P2 · confirmed, narrower (Astra) · refuter `W1-astra-2` · `server/src/routes/proxy.ts:583` · client/server
  - /proxy and /proxy2 pass upstream Report-To and NEL through from the app's origin, so a proxied target installs a Network Error Logging policy that reports the owner's requests to the instance (URL, referrer, status, timing) to a third party for up to a year
  - Trigger: Stranger plugin with update URL on attacker host; owner opens Settings > Plugins on an HTTPS instance; /proxy2 forwards attacker's Report-To + NEL (strip list lacks them); browser then reports every request to the instance to attacker's endpoint.
  - Refuter ran: Inert local header probe; browser effect specification only. Actor: Upstream service reached by owner’s client.
  - Evidence: `server/src/routes/proxy.ts:61,70,583,665`; header probe passed
  - Narrower: Confirmed: /proxy, /proxy2 and the hub proxy forward upstream Report-To and NEL headers under the app's origin. The reporting effect comes from reading the NEL draft and was not run. It needs a valid policy, an HTTPS origin and a supporting browser. Policies go stale after 48 hours, and sampling and referrer rules apply, so a year of reporting every request is not established.
  - Ran: A server probe with a loopback upstream sending empty Report-To and NEL objects saw both forwarded on all three routes; no browser, policy install or report delivery was run.
  - Preconditions: The owner, on an HTTPS deployment with a browser that supports NEL, opens Settings > Plugins with an installed plugin whose update host is hostile (or any proxied service sends a valid policy); ordinary once installed.
  - Note: The general strip list is at proxy.ts:61 and the hub list at proxy.ts:70 (used at proxy.ts:665); both omit the two fields.

## LIVE (chat-checkpoints, chat-metadata, live-update-feed, live-updates)

4 kept: 4 P2.

- **`LIVE-D1-1`** · P2 · confirmed, narrower (Astra) · refuter `W2-astra-r1` · `server/src/routes/events.ts:292` · server
  - The live-update socket's raw upgrade socket has no error listener while handleUpgrade awaits authorize; a TCP reset read inside that await is an unhandled 'error' event and the server process exits
  - Trigger: With a JWT payload naming a registered key (any observed JWT; the signature may be wrong), send a WebSocket upgrade GET /api/events/ws?risu-auth=\<token> and reset the TCP connection while subtle.verify runs; the unhandled socket 'error' exits the server.
  - Refuter ran: Probe: listener gap; crash: trace only. Actor: A normally connecting tab.
  - Evidence: `server/src/routes/events.ts:292`; lifecycle probe passed
  - Narrower: Confirmed: during the await on authorization (signature verification), the raw upgrade socket has no error listener. Not shown: that a TCP reset arrives in that window, that Node then exits, or how often that happens; no reset was sent and no crash was reproduced.
  - Ran: Probe opened one ordinary authenticated feed socket on a loopback app and saw zero raw-socket error listeners during the real signature check; the reset and process exit were not run.
  - Preconditions: Every ordinary feed connection by a signed-in tab passes this listener-free window; a crash additionally needs a connection error (such as a TCP reset) to arrive during signature verification, a timing condition not measured.
- **`LIVE-D2-1`** · P2 · confirmed (Astra) · refuter `W2-astra-1` · `shared/rerollCandidates.ts:187` · client/server/shared
  - After the newest reply grows past the slack of a candidate ring trimmed near 192 KiB (its stored translation arrives or the user edits it), every candidate switch on that reply is refused on tab and server, and a reload does not help
  - Trigger: Auto stored translation and long replies (or script vars): reroll in place until commit trims by bytes; the new reply's translation (or a longer edit) lands; press previous reply -> withCandidate refresh exceeds 192 KiB, strict normalize refuses, rerollCandidateUnavailable.
  - Refuter ran: probe. Actor: Person rerolling long translated replies.
  - Evidence: `shared/rerollCandidates.ts:187`; four refusals on both sides after readback
- **`LIVE-DG-1`** · P2 · confirmed, narrower (Astra, then an orchestrator probe) · refuter `W2-astra-r1` · `server/src/routes/events.ts:310` · server
  - A live-update socket stays authorized for the life of the process after its five-minute JWT expires: a token read once from a request log keeps receiving every committed change and can take over a host's presence
  - Trigger: Read one feed URL (?risu-auth=\<JWT>) from a proxy log; within 5 min open /api/events/ws with it; after exp the socket stays attached and gets every later change frame (chat row and record patches) until restart, and its register frames can unset a host's presence.
  - Refuter ran: Probe: attachment timers; post-expiry access: trace only. Actor: An already authenticated feed client.
  - Evidence: `server/src/routes/events.ts:270`; expiry-impact probe not run
  - Orchestrator: Astra traced handshake-only authorization and no expiry timer, and did not cross a token's expiry. The orchestrator's probe (refute/scratch/W4-orch/W4-orch-live.probe.test.ts, written during wave 4) opened the feed socket on a real listening test server with a token that lives 2 seconds and waited 3.2 seconds: the server then refused that token for a new socket (401) and for a resource request (400), while the first socket stayed open, received the change frame of a character committed after the expiry, and its register frame replaced the host registration of another client id (isHost false, the name changed). Narrower: the frame observed carries the resource's kind, id and revision, not its data; patch-carrying frames, the five-minute production lifetime and a token taken from a log were not run.
  - Narrower: Confirmed with a 2-second token: after expiry new sockets and requests are refused, yet the open socket kept receiving change frames and its register frame took over another client's host registration. The frame seen carried kind, id and revision only; patch frames (bodies optional, over-budget ones dropped), the five-minute lifetime and a logged token were not run.
  - Ran: Orchestrator probe, real test server: a 2-second token got 401/400 for new use after 3.2 seconds, while its open socket received a post-expiry change frame and replaced a host registration.
  - Preconditions: Someone obtains a valid feed token (for example from a proxy log of the ?risu-auth URL) and opens the feed within its five-minute life; token exposure was not simulated and its frequency is unknown.
- **`LIVE-DG-2`** · P2 · confirmed, narrower (Astra) · refuter `W2-astra-1` · `shared/rerollCandidates.ts:318` · client/server/shared
  - A trailing comment (the branch marker) makes rerollTurnStart take the whole turn: rerolling the second of two consecutive replies right after branching removes both and rolls back only the second one's variables
  - Trigger: With say-nothing off, send then empty-Send (replies A, B), Branch on B, press reroll (icon on B) in the new chat: rerollTurnStart reads the branch comment as last speaker, so A, B and the comment are removed, one reply regenerates, only B's variables roll back.
  - Refuter ran: probe. Actor: Person branching consecutive replies.
  - Evidence: `server/src/prompt/runner.ts:449`; removes A and B, restores only B; source retains A
  - Narrower: Confirmed in the branch: rerolling B removes A, B and the branch marker, restores only B's variable checkpoint, and A's effects stay. The loss is limited to the active branch: the source chat still holds A, and the server attempts a before-loss history capture when history is on (its success was not checked).
  - Ran: Real generation routes made A and B under an hp trigger; a branch saved via the resource route lost both on reroll, hp stayed 8. Branch UI traced only.
  - Preconditions: With Say nothing off, a user sends then empty-Sends to get two consecutive replies from one character, branches on the second, then rerolls it in the new chat; deterministic, no race, but a specific sequence.

## LLM1 (llm-requests)

13 kept: 1 P1, 12 P2.

- **`LLM1-D2-2`** · P1 (filed as P2) · confirmed (Sol) · refuter `W1-sol-3` · `server/src/llm/anthropic.ts:1176` · server
  - A failed Claude tool follow-up fails the whole attempt, so the outer loop re-sends the original prompt and the model's tools run again (duplicate side effects, lost tool round)
  - Trigger: Job with a Claude model and a side-effecting MCP tool, requestRetrys>=1: the tool runs, the follow-up gets 529/5xx/empty content; requestClaudeHTTP returns fail, the outer loop re-sends the original prompt and the tool runs a second time
  - Refuter ran: Probe. Actor: Claude provider and tool-using chat.
  - Evidence: One local 529 caused an original-prompt retry and two persisted GraphMem entries. `server/src/llm/anthropic.ts:1176`
  - Preconditions: A chat or job on a Claude model with a side-effecting tool enabled (the probe used internal:graphmem writeMemory). The follow-up request after a tool call has to fail with 529, a 5xx or empty content while retry budget remains (requestRetrys defaults to 2). The tool runs a second time only if the model asks for it again when the original prompt is re-sent.
  - Note: A failed follow-up makes the outer loop re-send the original prompt without the completed tool round. The tool runs a second time only if the model calls it again on that attempt, which the probe scripted. This covers every Claude request with tools, since those are always buffered (anthropic.ts:113), whenever requestRetrys is above 0 (default 2).
- **`LLM1-D1-1`** · P2 · confirmed, narrower (Sol) · refuter `W1-sol-3` · `server/src/llm/openAI/requests.ts:150` · server
  - A remembered tool call is replayed with the argument type of the adapter that recorded it, so after a model switch every request of that chat sends a body the new provider refuses
  - Trigger: Claude/Gemini model calls an MCP tool with Remember Tool Usage on (record arg is an object); owner switches the chat to an OpenAI-compatible model and sends: the replay puts the object in tool_calls\[\].function.arguments, a 400 on every later send (reverse for string args).
  - Refuter ran: Probe. Actor: User switching providers.
  - Evidence: Both switch directions sent the wrong argument type. Gemini replay also requires the tool to be offered. `server/src/llm/google.ts:296`
  - Narrower: Confirmed: a remembered tool call replays its stored argument type after a Claude-to-OpenAI-Chat switch (object sent) or the reverse (string sent). Only a strict endpoint refuses it, and only on sends whose prompt still holds that tool exchange; a permissive proxy accepts it. Gemini replays it only when the same tool is offered again.
  - Ran: Probe through the real generation route with local provider stand-ins enforcing type: Chat refused two sends with an object, Claude one with a string; Responses and Gemini by trace.
  - Preconditions: A user with Remember Tool Usage on (the default) has a model call an MCP tool, then switches the chat's bound profile between Claude and an OpenAI-compatible model on a strict endpoint and sends again; ordinary for provider switchers.
- **`LLM1-D1-2`** · P2 · confirmed (Sol) · refuter `W1-sol-3` · `server/src/llm/openAI/requests.ts:1353` · server
  - The streaming OpenAI Chat tool loop skips a tool call whose arguments is empty, leaving it unanswered in the follow-up, so the follow-up is refused and the reply fails
  - Trigger: Streaming on, an OpenAI-compatible provider streams a parameterless tool call with function.arguments "": the call is skipped but kept in the assistant tool_calls, the follow-up has no tool message, the provider answers 400 and the reply fails; buffered mode runs it as {}.
  - Refuter ran: Probe. Actor: OpenAI-compatible provider or proxy.
  - Evidence: Streaming sent an unanswered call and failed on the local 400. `server/src/llm/openAI/requests.ts:1353`
- **`LLM1-D1-3`** · P2 · confirmed, narrower (Sol) · refuter `W1-sol-3` · `server/src/llm/openAI/requests.ts:197` · server
  - The OpenAI Chat adapter sends any system or user message whose text contains \<tool_call> as an assistant message and drops its images
  - Trigger: Import a card whose description contains the literal \<tool_call> (or type it in a message with an image) and chat on the OpenAI Chat adapter: that system/user message is sent as role assistant, the tag example removed and the image dropped.
  - Refuter ran: Probe. Actor: Card author or chat user.
  - Evidence: Tagged prose changed role and lost the image. A tag-only user entry disappeared. `server/src/llm/openAI/requests.ts:197`
  - Narrower: Confirmed on the Chat adapter: a system or user message containing \<tool_call> is sent as assistant, paired-tag text that is not a stored record is removed, a user image is dropped, and a tag-only user message is omitted entirely. Image loss needs an attachment and an image-capable model; the Responses adapter is unaffected. The refuter named no excluded variant.
  - Ran: Probe stored a tagged description through the character resource and sent a PNG inlay over the real route: roles and parts on the wire changed as stated; card import traced.
  - Preconditions: A card author puts a literal \<tool_call> in a description, or a user types one in a message (with an image for image loss), and the chat uses the OpenAI Chat adapter; otherwise a normal send.
- **`LLM1-D1-4`** · P2 · confirmed, narrower (Sol) · refuter `W1-sol-3` · `server/src/llm/jsonSchema.ts:181` · server
  - extractJSON returns the intermediate object for any multi-segment path (the help text's own example), so the reply becomes \[object Object\] or a non-string
  - Trigger: Enable Schema and set Extract JSON to the documented example response.text.0; a buffered Claude answer {"response":{"text":\["hello"\]}} becomes the reply "\[object Object\]" (other adapters return a non-string result).
  - Refuter ran: Probe. Actor: User configuring Extract JSON.
  - Evidence: An object intermediate produced `[object Object]` in Claude and a trim error in Chat. `server/src/llm/jsonSchema.ts:181`
  - Narrower: Confirmed: when the path descends through a parsed object or array (as the documented response.text.0 does), the intermediate value is returned. Claude then stores "\[object Object\]"; the Chat adapter's buffered reply fails at the runner's trim(). A missing property returns empty and a scalar intermediate is stringified, so not every multi-segment path; other adapters were not shown.
  - Ran: Probe set the documented path via the preset resource and sent over the real route with stand-in replies: Claude persisted \[object Object\], Chat failed at trim(); single-segment control stored hello.
  - Preconditions: A user enables Schema and sets Extract JSON to a nested path such as the help text's example, and the model returns valid JSON whose path passes through an object or array; opt-in setting, then every such reply.
- **`LLM1-D2-1`** · P2 · confirmed, narrower (Astra) · refuter `W1-astra-3` · `server/src/llm/anthropic.ts:1114` · client/server
  - The Claude tool loop does not catch a tool's own failure, so on a tab request one failing MCP tool call fails the whole request (every other adapter hands the error to the model)
  - Trigger: Tab request offering the chat's MCP tools (e.g. Suggestion, Claude sub model); Claude calls a tool whose tab callTool throws (remote MCP session ended, plugin tool error); tab answers failed; anthropic.ts:1114 rethrows, the request ends in error
  - Refuter ran: probe (3 passed). Actor: User of a Claude Messages auxiliary request with a throwing MCP tool.
  - Evidence: `server/src/llm/anthropic.ts:1114`; D2-1 probe
  - Narrower: Confirmed for tab auxiliary requests (e.g. Suggestion) on Claude Messages: a tool call that throws, such as a plugin error or ended MCP session, ends the request in error after one provider call. Bedrock never sends tools, ordinary MCP error responses already become text, and main reply jobs convert tool failures to text; only OpenAI Chat parity was run.
  - Ran: Real request and callback routes with a local provider: Claude ended in one SSE error after a failed tool callback; OpenAI Chat recovered; Bedrock sent no tools. Client retry traced.
  - Preconditions: An authenticated user with an enabled MCP or plugin tool runs a tab auxiliary request such as Suggestion on a Claude Messages (non-Bedrock) model, and the tool throws rather than returning an error.
- **`LLM1-D2-3`** · P2 · confirmed, narrower (Sol) · refuter `W1-sol-4` · `server/src/llm/anthropic.ts:1026` · server
  - Claude streaming and batch replies ignore Extract JSON, so with the same settings a streamed reply is the raw JSON while a buffered one is the extracted value
  - Trigger: Enable Schema + Extract JSON `response`, Claude main model with Response Streaming (or batching) on: the streamed and stored reply is the raw {"response":"Hello"}; with streaming off the same settings store Hello
  - Refuter ran: probe. Actor: Claude user with Extract JSON and batching enabled.
  - Evidence: `anthropic.ts:819` · raw batch reply persisted, HTTP SSE gap previously recorded
  - Narrower: Confirmed for the Claude batch path: a batch answer is enqueued raw (anthropic.ts:819) and stored as raw JSON. The streamed (SSE) half is a gap already recorded in an earlier audit (AUD-2) under the owner's Half Streaming decision, so the new part is batching only. Chats with offered tools never stream or batch.
  - Ran: Real generation jobs against stand-in Anthropic SSE and batch replies stored the raw JSON in both cases; the buffered control stored Hello.
  - Preconditions: A Claude Messages user with an Enable Schema + Extract JSON prompt preset turns on the experimental Claude Batching option and sends in a chat with no tools offered; every such batch answer is stored raw.
- **`LLM1-D3-1`** · P2 · confirmed, narrower (Sol) · refuter `W1-sol-4` · `server/src/llm/anthropic.ts:543` · server
  - With Claude Batching on, every buffered-only Claude request (memory summaries, translation, emotion) gets a batch stream back, which those callers refuse and cancel, so they always fail
  - Trigger: Turn on Claude Batching; use a Claude model for memory (HypaV3 subModel) or translation. memoryTaskHost asks useStreaming:false, requestClaude batches anyway and returns a stream, outer.ts passes it through (no escape), the host cancels it, hypav3.ts:2637 throws 'Unexpected response type'.
  - Refuter ran: probe. Actor: User with Claude Messages on a buffered auxiliary path and Claude Batching enabled.
  - Evidence: `POST /api/translate/message` · 502 and batch cancellation
  - Narrower: Confirmed: with Claude Batching on, a buffered Claude request is batched and returns a stream that the caller rejects. Probed for stored translation (502 after batch submit and cancel). Memory summaries and LLM emotion detection rest on a trace and fail only when they run; Bedrock, tool-offering requests, NanoGPT Messages and Ollama Cloud never batch.
  - Ran: The authenticated stored-translation API against stand-in batch and cancel acknowledgements submitted and cancelled a batch and returned 502, keeping the old translation; memory and emotion are trace only.
  - Preconditions: An owner turns on the experimental Claude Batching option and uses a Claude Messages connection for stored-message translation, HypaV3 or SupaMemory summarization, or LLM emotion detection; each matching request then fails.
- **`LLM1-D3-2`** · P2 · confirmed (Sol) · refuter `W1-sol-4` · `server/src/llm/jsonSchema.ts:195` · server
  - extractJSON tests for a leading '{' before jsonOutputTrimmer strips \<Thoughts> and a json code fence, so a reply with reasoning (Responses reasoning models, Claude with thinking) or a fenced answer is returned as raw JSON
  - Trigger: Enable Schema + Extract JSON 'response'; main model a GPT-5 '(Response API)' variant (reasoning summary 'auto'). extractResponsesText prepends \<Thoughts>, extractJSON sees no leading '{' and returns the text: the stored reply is raw JSON. Same for Claude with thinking or a fenced answer.
  - Refuter ran: probe. Actor: User with Extract JSON whose reply has a reasoning prefix or JSON fence.
  - Evidence: `jsonSchema.ts:194-199` · four prefixed or fenced replies stored raw JSON
- **`LLM1-D3-3`** · P2 · confirmed (Sol) · refuter `W1-sol-4` · `server/src/llm/openAI/requests.ts:827` · server
  - A buffered OpenAI Chat answer in the choices\[0\].text shape (OpenRouter Use Instruct Prompt) hands extractJSON a parsed object, which it returns unchanged, so the reply is a non-string and the job fails
  - Trigger: OpenRouter with Use Instruct Prompt, Enable Schema + Extract JSON, buffered request. Answer choices:\[{text:'{"response":"Hello"}'}\] -> JSON.parse -> extractJSON(object) returns the object -> runner.ts:2321 mess.trim() throws TypeError. Sibling of LLM1-D1-4.
  - Refuter ran: probe. Actor: User with Extract JSON receiving a buffered OpenAI-compatible text choice.
  - Evidence: `runner.ts:2321` · actual generation job ended with a trim TypeError
- **`LLM1-DG-1`** · P2 · confirmed (Astra) · refuter `W1-astra-3` · `server/src/llm/anthropic.ts:415` · client/server
  - A plugin body interceptor that changes a Bedrock body is applied after SigV4 signing, so AWS refuses every Bedrock request of the job
  - Trigger: Owner installs a plugin whose registerBodyIntercepter callback changes the body (e.g. adds temperature) and chats with a Bedrock Claude model; the server signs the body, the tab's interceptor changes it, the old signature is sent, and AWS answers 403 on every attempt.
  - Refuter ran: probe (3 passed; AWS rejection modeled). Actor: User with Bedrock and an enabled body-changing plugin.
  - Evidence: `server/src/llm/anthropic.ts:396`; `server/src/llm/transport.ts:441`; DG-1 probe
- **`LLM1-DG-2`** · P2 · confirmed, narrower (Sol) · refuter `W1-sol-4` · `server/src/llm/anthropic.ts:186` · server
  - Claude replays a remembered tool call as tool_use/tool_result blocks in a body with no tools (MCP turned off; always on Bedrock), which Anthropic refuses
  - Trigger: A Claude chat uses an MCP tool (Remember Tool Usage on); the owner turns the MCP module off and sends: the remembered call is replayed as tool_use/tool_result with no tools, refused (400) on every send. On Bedrock, tools are never sent at all.
  - Refuter ran: probe. Actor: User continuing a chat with remembered MCP history.
  - Evidence: `anthropic.ts:186,501` · replay sent without tool definitions on Claude Messages and default Bedrock
  - Narrower: Confirmed on Claude Messages: after a remembered tool call, a send with the tool module off replays tool_use/tool_result blocks with no tools field. The 400 comes from a mock enforcing the Messages validation rule, not a live call. Bedrock sends the same body; its refusal is unverified, and "always" is too broad since Additional Parameters can set Bedrock body fields.
  - Ran: A stored real dice tool call, module then off: the send and its retry omitted tools and a validating mock refused; a Bedrock stand-in received the same body.
  - Preconditions: A Claude chat holds a remembered MCP tool call in prompt history; the user turns the chat's tool module off (on Bedrock, not needed) and sends. Messages sends fail until the marker leaves the prompt or tools return.
- **`LLM1-DG-3`** · P2 · confirmed (Astra) · refuter `W1-astra-3` · `server/src/llm/openAI/requests.ts:204` · client/server
  - OpenAI Chat sends a user's audio or video attachment as an image_url part (Responses: as input_file), so every request of the chat is refused
  - Trigger: Owner attaches an mp3/mp4 with the composer picker in a chat on an OpenAI Chat model (e.g. GPT 4.1) and sends: the audio inlay goes out as an image_url data:audio part, OpenAI answers 400, and every later send fails while it is in the window.
  - Refuter ran: probe (5 passed; provider rejection modeled). Actor: User attaching audio/video to an OpenAI chat.
  - Evidence: `server/src/prompt/assemble.ts:1878`; `server/src/llm/openAI/requests.ts:204`; DG-3 probe

## LLM2 (llm-requests)

8 kept: 3 P1, 5 P2.

- **`LLM2-D1-1`** · P1 (filed as P2) · confirmed (Astra) · refuter `W1-astra-4` · `server/src/llm/request.ts:592` · client/server/shared
  - A profile whose custom model definition was deleted is sent to api.openai.com with the profile's bound custom-endpoint key and the whole prompt
  - Trigger: Owner deletes a Custom Models definition (xcustom:::) that a connection with a bound named key still uses, then sends: resolveModelInfo falls back to OpenAI-compatible, customURL stays undefined, and requestOpenAI posts the prompt and the custom key to api.openai.com.
  - Refuter ran: probe. Actor: Owner deleting a referenced custom definition.
  - Evidence: `W1-astra-4-d1-1.probe.test.ts`: 1 passed; `server/src/llm/openAI/requests.ts:644`
  - Preconditions: The owner deletes a Custom Models definition while a profile still uses it with a bound named custom key, which is occasional settings maintenance. Every later request on that profile then goes to api.openai.com with that key and the prompt text. No attacker is needed.
- **`LLM2-D2-1`** · P1 (filed as P2) · confirmed (Astra) · refuter `W1-astra-4` · `server/src/llm/request.ts:420` · client/server/shared
  - A tab request on a connection whose plugin provider is not loaded in that tab is sent to api.openai.com with the flat OpenAI key and the prompt (sibling of LLM2-D1-1)
  - Trigger: Profile on pluginmodel:::X in the sub slot; plugin off on this device (aux switch off), disabled, or still starting; auto-suggest/translate/Iris: tab resolves the id to as-is OpenAI, server lookup forces Plugin only for jobs, request posts to api.openai.com
  - Refuter ran: probe. Actor: Owner using an auxiliary slot whose plugin is unloaded.
  - Evidence: `W1-astra-4-d2-1.probe.test.ts`: 2 passed; `server/src/llm/request.ts:420`
  - Preconditions: The owner uses a plugin-provided model (pluginmodel:::) in an auxiliary slot, and the plugin is not loaded in this tab: it is off on this device (the aux-dependency switch defaults off) or globally disabled. Each auxiliary request then goes to api.openai.com until the plugin is enabled again or the slot is rerouted; this was verified for auto-suggest.
  - Note: Only the prompt text crosses, to a provider the profile did not choose. The flat OpenAI key goes to OpenAI itself (or an empty Bearer when none is stored), so unlike LLM2-D1-1 no key reaches the wrong host. Verified on the auto-suggest route with the plugin off on this device or disabled; other auxiliary routes were not tested.
- **`LLM2-D3-1`** · P1 (filed as P2) · confirmed (Astra) · refuter `W1-astra-4` · `server/src/llm/request.ts:934` · client/server/shared
  - A custom model definition (xcustom:::) with the NovelAI or Horde format ignores its URL: the prompt and the profile's bound key go to api.novelai.net / stablehorde.net
  - Trigger: Custom Models: add a definition with URL https://nai-proxy.example/... and Format NovelAI (or Horde); bind a custom named key on its profile in the main slot; send. requestNovelAI posts to api.novelai.net with Bearer \<key> (Horde: apikey to stablehorde.net).
  - Refuter ran: probe. Actor: Owner selecting NovelAI/Horde for a custom endpoint.
  - Evidence: `W1-astra-4-d3-1.probe.test.ts`: 2 passed; `server/src/llm/request.ts:934,1713`
  - Preconditions: The owner adds a Custom Models definition with its own URL, picks the NovelAI or Horde format that the editor offers, and binds a named key on its profile. Every request on that profile then goes to the public NovelAI or Horde host with that key and the prompt. No deletion, race or second failure is needed.
- **`LLM2-D1-2`** · P2 · confirmed (Sol) · refuter `W1-sol-5` · `server/src/llm/requests.ts:1069` · server
  - A thrown adapter error in a job request is always noRetry, so the job's outer loop skips requestRetrys for Claude-streaming and Gemini network failures
  - Trigger: Job send on Claude with streaming on (or Gemini); the connection fails before headers (reset/DNS). fetchStream throws, runInJob failed() returns noRetry:true, so requestChatDataOuter skips requestRetrys (default 2); OpenAI adapters and the tab path retry it.
  - Refuter ran: probe. Actor: User sending through Claude streaming or Gemini during a transient provider connection failure.
  - Evidence: `server/src/llm/requests.ts:1069`, `server/src/llm/outer.ts:222`
- **`LLM2-D1-3`** · P2 · confirmed (orchestrator) · `server/src/llm/request.ts:1358` · server
  - A NovelList HTTP error with a JSON body becomes a non-string fail result; runInJob throws before finalize, leaking the live request and leaving its history row pending
  - Trigger: NovelList model; the API answers non-2xx with a JSON body. requestNovelList returns result:\<object>; runInJob's redactor.text(object) throws a TypeError before finalize: live request leaks, history row stays pending, job fails with 'value.replace is not a function'.
  - Orchestrator: Sol's turn and two Astra turns were stopped by the provider filter before a report was written, but Astra had finished its probe (refute/scratch/W1-astra-r9). The orchestrator read the probe and reran it (1 passed): a 401 with a JSON body makes runInJob throw 'value.replace is not a function', the request stays live, finish is never called, the abort listener stays, and the history row stays pending until the next open marks it interrupted. Controls in the same probe: a plain-text 401 gives the normal fail result, and the tab route cleans up.
- **`LLM2-D1-4`** · P2 · confirmed (Sol) · refuter `W1-sol-5` · `server/src/llm/request.ts:328` · server
  - reformater passes system-message text as a String.replace replacement, so \$\$, \$&, \$\` and \$' in non-leading system messages are altered under default settings
  - Trigger: Default systemContentReplacement 'system: {{slot}}', a model without hasFullSystemPrompt (Claude etc.), and a non-leading system message containing \$\$ or \$&: String.replace expands them, so '\$\$x\$\$' is sent as '\$x\$' and '\$&' as '{{slot}}'.
  - Refuter ran: probe. Actor: User sending with a post-history system prompt or end interception containing dollar sequences.
  - Evidence: `server/src/llm/request.ts:328`, captured Claude Messages body
- **`LLM2-D2-2`** · P2 · confirmed, narrower (Astra) · refuter `W1-astra-4` · `server/src/llm/request.ts:1674` · client/server
  - A disabled (-1000) temperature, top_p or penalty is sent as -10/-1000 by the Horde, Ooba, OobaLegacy, NovelAI and NovelList adapters instead of being left out
  - Trigger: Horde model; untick the Temperature (or Top P) slider the UI shows for it, or import a preset with them disabled; send: params.temperature=-10, top_p=-1000, Horde answers 400. Ooba/mancer/NovelList send the same hidden values
  - Refuter ran: probe. Actor: Owner disabling sampling or reusing a prompt preset.
  - Evidence: `W1-astra-4-d2-2.probe.test.ts`: 6 passed; `server/src/llm/request.ts:1674`
  - Narrower: Confirmed on the wire: disabled values go out as temperature -10 for all five adapters, plus top_p -1000 for Horde and Ooba, Ooba penalties -10, and OobaLegacy topP -1000. NovelAI and NovelList read their own fields for top-p and penalties. Horde's 400 rejection and real backend effects were not shown; WebLLM was not probed.
  - Ran: Probe sent through the real HTTP route for all five adapters with a disabled preset and captured outbound bodies; OpenAI control omitted the fields; provider responses were local stand-ins.
  - Preconditions: Horde or NovelAI users untick an offered sampling slider; Ooba, Mancer and NovelList users meet it by keeping or importing a prompt preset with disabled values when switching profiles; additional-parameter overrides can mask it.
- **`LLM2-D3-2`** · P2 · confirmed, narrower (Sol) · refuter `W1-sol-5` · `server/src/llm/requests.ts:1147` · server
  - A job's OobaLegacy stream hands bare strings to job readers that expect { "0": text } snapshots, so Lua LLM(streaming) or a v2RunLLM trigger gets only the reply's first character
  - Trigger: Main slot on mancer (OobaLegacy); a card's Lua with low-level access calls LLM(prompt,false,'{"streaming":true}'). forceStreaming opens the WebSocket stream of strings; runInJob casts them through; collectStreamText reads "Hello"\["0"\] = "H".
  - Refuter ran: probe. Actor: User running a privileged Lua streaming call with an options table or a streaming v2RunLLM effect on OobaLegacy.
  - Evidence: `server/src/llm/requests.ts:1147`, stored auxiliary result was `H`
  - Narrower: Confirmed: on an OobaLegacy profile, a streamed job request yields bare strings, so privileged Lua LLM and a streaming v2RunLLM store only the first character as success. Narrower: the finder's three-argument call with a JSON-string option never streams; Lua needs the access key and an options table, the native effect needs Response Streaming on, and main replies are unaffected.
  - Ran: Probe with a local WebSocket stand-in emitting two text_stream deltas: Lua (options table) and native v2RunLLM (Response Streaming on) stored 'H'; JSON-string Lua and streaming-off controls stored the full answer.
  - Preconditions: A user on an OobaLegacy (Mancer) profile runs a privileged card whose Lua streams via an options table, or a streaming v2RunLLM effect with Response Streaming on; both need the low-level grant and a legacy provider.

## LLM3 (llm-requests)

3 kept: 3 P2.

- **`LLM3-D1-1`** · P2 · confirmed, narrower (Astra) · refuter `W2-astra-2` · `src/lib/Setting/Pages/Model/ModelProfileEditor.svelte:236` · client/server
  - A lapsed NanoGPT subscription (or a failed read) hides the only 'Use subscription endpoint' control while the stored flag stays on and the server keeps routing NanoGPT requests to the subscription endpoint
  - Trigger: Enable 'Use subscription endpoint' while NanoGPT reports active; subscription lapses; reopen the nanogpt profile: dashboard stores state 'inactive', checkbox hidden (:236), flag still true, server requests.ts:637-641 still uses /api/subscription/v1. No UI path back.
  - Refuter ran: probe + server trace. Actor: User with subscription routing enabled.
  - Evidence: `ModelProfileEditor.svelte:236`; NanoGPT probe: 2 passed
  - Narrower: Confirmed: when the dashboard read returns inactive or fails, the editor hides the 'Use subscription endpoint' checkbox while the stored flag stays true, and catalog NanoGPT requests keep the subscription URL. A failed read does not prove a lapse or failing requests, and a later active or grace read brings the control back. Provider rejection was not tested.
  - Ran: Component probe on the real editor and dashboard: a flag enabled on an active read stayed true with the checkbox hidden after inactive and null reads; server URL choice is trace only.
  - Preconditions: A NanoGPT subscriber enables subscription routing while the account reads active, then reopens the profile when the account reads inactive or the account read fails; one account and one read outcome, an ordinary sequence.
- **`LLM3-D2-1`** · P2 · confirmed, narrower (Astra) · refuter `W2-astra-2` · `src/ts/process/request/transport.ts:235` · client/server
  - A tab request whose discovered MCP tools include one without a description (optional in MCP) is refused by the route with 400 'tools must be { name, description, inputSchema } entries' on every attempt; the server's own MCP readers default it to ""
  - Trigger: Enable a module (imported or own) whose https MCP server lists a tool with no description; translate a message, open Suggestions or the HypaV3 summary: each attempt gets HTTP 400 from parseLlmRequestBody and the request fails after requestRetrys, while chat replies work.
  - Refuter ran: probe. Actor: User who configured a remote MCP.
  - Evidence: `src/ts/process/request/transport.ts:235` → `server/src/routes/llm.ts:158`; two HTTP 400 responses
  - Narrower: Confirmed: if a remote MCP server lists a tool with no description, every server-dispatched tab request (translation, Suggestions) fails with HTTP 400, retries included. The imported-module route does not hold, because .risum and file imports strip MCP configuration. The owner must add the server by MCP URL (or a plugin MCP). Plugin and WebLLM local dispatch are unaffected.
  - Ran: A probe called requestChatData in translate mode against a local MCP stand-in listing one tool without description; both attempts got HTTP 400 from the real route; provider admission never ran.
  - Preconditions: The owner adds a remote MCP server through the MCP URL action and enables it, and that server lists a tool without a description; the refuter calls this a realistic integration shape, not hand-edited storage.
- **`LLM3-DG-1`** · P2 · confirmed, narrower (Astra) · refuter `W2-astra-2` · `src/ts/process/request/request.ts:405` · client/server/shared
  - A tab internal:aiaccess runLLM request rediscovers the chat's tools and offers runLLM again, with no nesting guard and no abort, so recursive runLLM calls chain billed provider requests without a depth bound (the server job host refuses a nested runLLM)
  - Trigger: Owner enables internal:aiaccess on a chat; a suggestion/translation request runs; the model calls runLLM asking for runLLM again. Each nested requestChatData (aiaccess.ts:46, no tools, no signal) offers runLLM again with a fresh budget; cancel and parent timeouts do not stop it.
  - Refuter ran: bounded probe + server trace. Actor: User enabling AI access; model chooses the offered tool.
  - Evidence: `src/ts/process/mcp/mcp.ts:375`; `aiaccess.ts:47`; three-request probe
  - Narrower: Confirmed: with AI access enabled, each nested runLLM request is offered runLLM again with no nesting guard, and stopping the root does not abort pending nested calls. It is not unbounded: the server allows 32 simultaneous requests per client, callbacks time out after 60 s, and longer chains need the model to keep choosing runLLM. No billing was measured.
  - Ran: A probe ran requestChatData with internal:aiaccess and two scripted runLLM callbacks: all three requests offered runLLM; aborting the root left both children un-aborted; server limits and job-host guard traced only.
  - Preconditions: The owner enables the internal:aiaccess module, a server-dispatched auxiliary request such as Suggestions runs, and the model calls the offered runLLM tool; not a default configuration, and real models' likelihood of doing so was not measured.

## LOREOOC (lorebook-editor, ooc-session)

7 kept: 2 P1, 5 P2.

- **`LOREOOC-D2-1`** · P1 (filed as P2) · confirmed (Sol) · refuter `W4-sol-1` · `src/lib/SideBars/LoreBook/LoreOverrideList.svelte:325` · client
  - While a pinned chat's snapshot is loading or its read failed, valid overrides of snapshot entries show as orphans and Delete/Move removes them
  - Trigger: Chat pinned to version v1 overrides v1 entry Y that the head lacks; open it with v1 uncached or after a failed read: effectiveCharacter falls back to head, overrides section auto-opens with Y as 'original deleted'; Delete+confirm removes the valid override (writableRef's state guard missing)
  - Refuter ran: probe. Actor: Owner acting on a false orphan while the snapshot is loading or failed.
  - Evidence: `LoreOverrideList.svelte:178`, :322-348
  - Preconditions: A chat pinned to an earlier card version holds an edited override of an entry the head no longer has (the usual setup is a merge with 'pin previous'). The owner opens it while that snapshot is still loading cold or after its read failed, then clicks Delete or Move on the 'Original deleted' row, which opens automatically, and confirms.
  - Note: Only Delete loses the edited override text. Move turns it into an independent chat-local entry that can fire together with the snapshot's original.
- **`LOREOOC-D2-3`** · P1 (filed as P2) · confirmed (Sol) · refuter `W4-sol-1` · `src/lib/SideBars/LoreBook/LoreBookData.svelte:291` · client
  - Deleting a head entry removes the selected pinned chat's child link although the chat's snapshot still holds that entry (also bulk delete, LoreBookList.svelte:716)
  - Trigger: Chat A has child link x to entry X; A pinned to snapshot v1 holding X (id x), head also holds X (duplicate+merge with pin previous). With A selected, delete X from the head: cascade strips A's link though v1 still resolves it; cannot be re-added
  - Refuter ran: probe. Actor: Owner deleting current-card lore with a linked pinned chat selected.
  - Evidence: `LoreBookData.svelte:291`, `LoreBookList.svelte:716`
  - Preconditions: The selected chat is pinned to a snapshot that holds an entry with the same id as a head entry (duplicate plus merge with 'pin previous'), and it has a local child activation link to that entry. The owner deletes that entry from the current card, singly or in bulk. Only the selected chat loses the link, and the checkbox to restore it is no longer offered.
- **`LOREOOC-D1-1`** · P2 · confirmed, narrower (Sol) · refuter `W4-sol-1` · `src/lib/SideBars/LoreBook/LoreOverrideList.svelte:340` · client
  - Deleting or moving an orphaned override in a windowed chat does nothing after the user confirms, with no message
  - Trigger: Chat with >30 messages (opens as a window, hasOlder). It has an orphaned override. Click Delete or Move on the orphan and confirm: ensureChatLoaded runs loadChat, which installs a new chat object, so overrides.includes(target) is false and resolveOrphan returns without writing.
  - Refuter ran: probe. Actor: Owner resolving an orphan while the chat still holds a partial window.
  - Evidence: `LoreOverrideList.svelte:336-340`, `chatStore.svelte.ts:8050`
  - Narrower: Confirmed only for the first confirmed Delete or Move while the chat is held as a partial window: it full-loads the chat and silently writes nothing. A second click works, and no edits are lost. If the head entry was deleted with this chat selected, the chat is already fully loaded and the first click works in that visit.
  - Ran: The real Lorebook Chat tab over a 30-row window of a 31-message chat: first Delete/Move fetched the full chat and changed nothing, no alert; second click succeeded.
  - Preconditions: An owner has an orphaned chat override (its head entry deleted), opens that chat of more than 30 messages from an unloaded state, then clicks Delete or Move on the orphan and confirms.
- **`LOREOOC-D2-2`** · P2 · confirmed (Astra) · refuter `W4-astra-3` · `src/lib/SideBars/LoreBook/LoreBookData.svelte:368` · client/server
  - In a version-pinned chat, 'Always active in this chat' links a head entry the snapshot does not hold: box shows checked, nothing activates
  - Trigger: Local activation setting on; chat pinned to v1; head entry E absent from v1 by id (added later, merged card, or id-less). Tick 'Always active in this chat' on E: head id + child link written, box checked; server activation reads v1 lore, link matches nothing
  - Refuter ran: Probe; server path traced. Actor: User enabling local activation in a pinned chat.
  - Evidence: `LoreBookSetting.correctness.probe.test.ts:129`: checked link, ready snapshot, no activation; unpinning activates it
- **`LOREOOC-D3-1`** · P2 · confirmed (Astra) · refuter `W4-astra-3` · `src/lib/SideBars/LoreBook/LoreBookSetting.svelte:110` · client/server/shared
  - The CHAT bulk always-active toggle (and a chat folder's sun toggle) turns the chat's child links off: 'Always active in this chat' stays checked and the entry no longer activates
  - Trigger: Bulk Enabling and Local Activation on; tick 'Always active in this chat' on entry E (chat gets child link, key "", alwaysActive true); click footer CHAT: link gets alwaysActive false, activation.ts:375 skips it, E stops injecting; box stays checked.
  - Refuter ran: Two probes; server path traced. Actor: User using CHAT or a chat folder's activation toggle.
  - Evidence: `LoreBookSetting.correctness.probe.test.ts:156`, `:168`: child turns off, preview loses entry, checkbox stays checked
- **`LOREOOC-DG-1`** · P2 · confirmed (Sol) · refuter `W4-sol-2` · `src/lib/SideBars/LoreBook/LoreBookSetting.svelte:151` · client
  - A card carrying the retired lorePlus flag hides the entries' activation keys, secondary keys, order, selective and regex fields; new entries get no key and never activate unless always active, and the switch back is shown only with Experimental on
  - Trigger: Import a V2/V3 card with extensions.risuai.lorePlus true (characterCards.ts:1464 stores it). Open the character's lorebook with Experimental off: entries show no keys/order fields (LoreEntryFields !lorePlus), activation still uses them, + adds keyless inert entries, no checkbox to undo.
  - Refuter ran: probe. Actor: User importing a flagged card.
  - Evidence: `LoreBookSetting.svelte:151,189`, `activation.ts:375,651`
- **`LOREOOC-DG-2`** · P2 · confirmed (Astra) · refuter `W4-astra-3` · `src/lib/SideBars/LoreBook/LoreBookSetting.svelte:181` · client/server/shared
  - Unticking 'Use global settings' copies the global depth and budget but sets recursiveScanning false, while the global behavior scans recursively (activation.ts:350 ?? true); recursive lore stops activating
  - Trigger: Character with no loreSettings whose entry B activates only through entry A's content. Lorebook > Settings, untick 'Use Global Settings' to change the budget. loreSettings.recursiveScanning becomes false; next send activates A but not B.
  - Refuter ran: Probe; server path traced. Actor: User switching recursive lore to character settings.
  - Evidence: `LoreBookSetting.correctness.probe.test.ts:204`: Castle + Dragon becomes Castle

## MCP (mcp)

11 kept: 3 P1, 8 P2.

- **`MCP-D1-2`** · P1 · confirmed (Sol) · `src/ts/process/mcp/filesystemclient.ts:706` · client
  - fs_move_file deletes the file when source and destination name the same file (case-only rename on Windows/macOS, or the same path spelled twice)
  - Trigger: Enable internal:fs on Chrome/Edge (Windows/macOS), ask to rename Report.txt to report.txt: fs_move_file copies onto the same file, then removeEntry deletes it and answers success. Any FS: {source:'a.txt',destination:'a.txt'}.
  - Evidence: same-entry move removes the only file and reports success
  - Preconditions: The user has enabled the opt-in internal:fs MCP module and granted write access to a picked directory. A fs_move_file call (from the model, a server job through the tab, or Playground) then names the same entry as source and destination. That happens with a case-only rename on a case-insensitive volume, or with an identical or extra-slash path on any volume. The refuter's probe simulated the case-insensitive lookup in memory.
- **`MCP-D2-1`** · P1 (filed as P2) · confirmed (Sol) · `src/ts/process/mcp/filesystemclient.ts:804` · client
  - fs_find_duplicates with a sub-directory path and byContent resolves the sub-directory-relative paths from the picked root: real duplicates are reported as none, or other files are hashed
  - Trigger: internal:fs enabled, picked dir holds photos/a.jpg and photos/b.jpg with equal bytes; model calls fs_find_duplicates {path:"photos", byContent:true}; collectFiles gives "a.jpg", getFileHandle resolves it from root -> NotFound, skipped -> "No duplicate files found by content".
  - Evidence: hashing reopens paths from the picked root: false negatives and false positives
  - Preconditions: The owner has added and enabled the internal:fs MCP module and picked a folder. The model (or a Playground Execute) then calls fs_find_duplicates with a sub-folder path and byContent:true. Every such call goes wrong: when the picked root has no files with the same names it reports 'no duplicates', and when it does, it hashes the root's files instead.
  - Note: The refuter's probe found two more effects. The name-only mode and fs_search_files return paths without the sub-folder prefix. So a later fs_delete_file on a reported path removes the same-named file at the picked root, not the one in the sub-folder (this needs a second, write-permitted call).
- **`MCP-DG-3`** · P1 (filed as P2) · confirmed (Astra) · refuter `W1-astra-5` · `shared/mcp/graphmem.ts:124` · client/server/shared
  - writeMemory appends a second entry under an existing name and readMemory always answers the first: an updated memory is never read back
  - Trigger: Enable internal:graphmem; the model calls writeMemory {name:'Alice', summary:'likes tea'}, later writeMemory {name:'Alice', summary:'drinks coffee'}; every later readMemory {query:\['Alice'\]} answers 'likes tea' (push at :124, graph.find first match at :173).
  - Refuter ran: Probe. Actor: Owner/model using graph memory.
  - Evidence: `graphmemDuplicate.W1-astra-5.probe.test.ts`: 1 passed; `shared/mcp/graphmem.ts:124,173`
  - Preconditions: The owner has imported and enabled the optional GraphMem MCP module, and the model writes a second entry under a name it already used. This is an ordinary update with no race or third party. From then on, every read that finds that name returns the oldest summary, while the newer one stays stored.
- **`MCP-D1-1`** · P2 · confirmed (Astra) · `src/ts/process/mcp/mcplib.ts:813` · client
  - The tab's remote MCP handshake logs in again without bound when the server keeps refusing refreshed tokens (endless refresh loop, authRefreshes rewritten every turn, never settles)
  - Trigger: Import an MCP URL whose auth server issues refresh tokens but whose MCP endpoint answers 401 to them (audience mismatch, or a hostile server from a stranger's module); after one login, handshake 401 -> refresh 200 -> handshake 401 repeats forever, rewriting authRefreshes.
  - Evidence: five refresh rounds, stopped only by the probe
- **`MCP-D1-3`** · P2 · confirmed (Astra) · `src/ts/process/mcp/filesystemclient.ts:356` · client/server
  - fs_read_file on a PDF answers image content whose data is a full data: URL; the Anthropic adapter sends it as raw base64 and the request fails
  - Trigger: Enable internal:fs, use a Claude model, ask to read report.pdf: fs_read_file answers image entries with data 'data:image/jpeg;base64,...'; anthropic.ts puts it into source.data as raw base64 and the follow-up request is refused (400).
  - Evidence: data URL reaches the Anthropic request unchanged
- **`MCP-D1-4`** · P2 · confirmed (Sol) · `src/ts/process/mcp/filesystemclient.ts:433` · client
  - fs_read_file fails for any image larger than about 120 KB: bytes spread into String.fromCharCode throw RangeError
  - Trigger: Enable internal:fs and ask the model to read a 1 MB photo.png (or run fs_read_file from Playground > MCP): String.fromCharCode(...bytes) throws RangeError and the tool answers 'Error reading file: Maximum call stack size exceeded'.
  - Evidence: a 1 MiB PNG throws a stack error; browser cutoffs not measured
- **`MCP-D1-5`** · P2 · confirmed, narrower (Astra) · `shared/mcp/risuaccess/modules.ts:509` · client/server/shared
  - risu-set-module-info turns on a module's lowLevelAccess (Lua network and LLM calls) behind a consent that says only 'modify module (X) information'
  - Trigger: With internal:risuai enabled, a stranger's module (imported without low-level access) tells the model to call risu-set-module-info {lowLevelAccess:true}; the consent says only 'modify module (X) information'; allowing it lets the module's Lua reach the network.
  - Evidence: consent prompt is generic; denial works; effects after approval traced only
  - Narrower: Confirmed: risu-set-module-info can set lowLevelAccess true and the consent text is the same generic 'modify module information' as for a description change. Approval is still required and denial works. The write after approval, the Lua network use it enables, and model manipulation were not exercised (source trace only).
  - Ran: Probe drove the real job tool dispatcher with internal:risuai enabled, captured the consent question (identical to an ordinary change) and denied it: no write; approval effects are trace only.
  - Preconditions: The owner has imported and enabled the internal:risuai (Risu Access) MCP module, the model calls risu-set-module-info with lowLevelAccess:true (for example steered by another author's module), and the owner approves the generic prompt.
- **`MCP-D2-2`** · P2 · confirmed, narrower (Astra) · `src/ts/process/mcp/filesystemclient.ts:451` · client/server
  - fs_read_file answers SVG/ICO/BMP/HEIC/AVIF/TIFF as image content with that MIME type; the Anthropic adapter forwards it and the whole request fails (sibling of MCP-D1-3)
  - Trigger: internal:fs enabled, Claude model, ask to look at icon.svg (\<120 KB); tool answers {type:image, mimeType:image/svg+xml}; anthropic.ts:1131 sends media_type image/svg+xml in tool_result; API answers 400 and the generation fails.
  - Evidence: SVG fails; HEIC/AVIF/TIFF depend on the MIME type the browser assigns
  - Narrower: Confirmed for SVG: fs_read_file returns it as image content with image/svg+xml, the Anthropic adapter forwards it and the request fails. SVG/ICO/BMP enter the image branch by extension (an empty MIME becomes application/octet-stream). HEIC/AVIF/TIFF do so only if the browser supplies an image/\* type; with an empty type they are read as text.
  - Ran: Probe returned an SVG through the real filesystem client and Anthropic adapter to a local stand-in rejecting non-JPEG/PNG/GIF/WebP types: request failed; empty-MIME HEIC came back as text; others traced.
  - Preconditions: The owner has enabled the internal:fs filesystem MCP, picked a directory, uses a Claude model, and asks it to read an ordinary small SVG (or ICO/BMP) file; no malicious file is needed.
- **`MCP-D2-3`** · P2 · confirmed, narrower (Astra) · `src/ts/process/mcp/aiaccess.ts:46` · client/server
  - The tab's runLLM starts a nested request that lists the chat's tools again, runLLM included, with no nesting or one-at-a-time bound (the server job host refuses nested runLLM): LLM requests can chain without end
  - Trigger: internal:aiaccess module enabled; auto-suggest (Suggestion.svelte:350, no tools) offers runLLM; model (e.g. steered by a stranger's card text) calls runLLM; aiaccess.ts:46 requestChatData without tools lists runLLM again; repeats, each a paid request, signal dropped.
  - Evidence: nested calls recur; a cap of 32 live requests exists
  - Narrower: Confirmed: the tab's runLLM child request offers runLLM again, has no depth or one-at-a-time guard, and drops the parent's abort signal. Live requests do not pile up without end: the server refuses a tab's 33rd live request (429) and callbacks expire after 60 seconds. The cap limits concurrency, not total count; endless chaining was not shown.
  - Ran: Probe ran one nesting level through the real tab request and MCP path: both requests offered runLLM and the child got no signal; a server probe confirmed the 32-request cap.
  - Preconditions: The owner has enabled the internal:aiaccess module and uses a tab auxiliary request that lists chat tools (such as auto-suggest), and the model chooses to call runLLM; ordinary server generation jobs use the guarded host.
- **`MCP-D3-1`** · P2 · confirmed (Astra) · `src/ts/process/mcp/mcplib.ts:767` · client/server
  - Both remote MCP clients fall back to legacy SSE only on a 404 from the initialize POST (also server/src/mcp/client.ts:592): a legacy server answering 405 (Python FastMCP, mcp-go) never connects; import fails and jobs offer none of its tools
  - Trigger: Import MCP http://localhost:8000/sse served by a Python FastMCP SSE server: POST /sse answers 405, handshake throws 'MCP Handshake Failed' with no GET sent; import says 'MCP module not found or invalid URL'; a job's McpClient fails identically at client.ts:592.
  - Evidence: both clients fail on 405; 404 falls back
- **`MCP-DG-4`** · P2 · confirmed, narrower (Astra) · refuter `W1-astra-r3` · `src/ts/process/mcp/mcplib.ts:671` · client
  - Concurrent tab requests on a registered legacy-SSE client after its stream dropped each handshake; each later connectLegacy aborts the earlier session, so all but one fail
  - Trigger: Global module with a legacy-SSE MCP server (POST answers 404) behind a proxy that closes idle streams; LLM auto-translate on. After the stream drops, a chat translates several messages at once; each request handshakes the same client and each later connectLegacy aborts the earlier: k-1 fail.
  - Refuter ran: Probe. Actor: User of rendered LLM translation with an enabled legacy SSE MCP module.
  - Evidence: `W1-astra-r3.legacyReconnect.probe.test.ts`: after EOF, 2/3 discoveries reject; `mcplib.ts:682` aborts the preceding session
  - Narrower: Confirmed: after a legacy-SSE stream drops, overlapping tool discoveries each start a handshake and each later one ends the earlier session, so all but the last fail. Reaching it via translation needs the non-default rendered-output LLM translation with cache-only auto-translation off; calls after the reconnect completes succeed, and failed translations alert and keep the original text.
  - Ran: Probe ran the public registry getTools against a local legacy-SSE server: after stream EOF, three overlapping discoveries gave two session-ended rejections and one success; translation callers were traced.
  - Preconditions: A user enables a module with a legacy-SSE MCP server, picks rendered-output LLM translation with auto-translate on and cache-only off, and several uncached messages render together after the stream drops; non-default configuration.

## MEDIA (embeddings, media-aux)

4 kept: 2 P1, 2 P2.

- **`MEDIA-D1-1`** · P1 (filed as P2) · confirmed, narrower (Sol) · refuter `W4-sol-2` · `src/lib/Playground/PlaygroundSubtitle.svelte:466` · client
  - Local Whisper gets device-rate PCM as if 16 kHz, unchunked: only the first \~10 s are transcribed, slowed \~3x, timestamps \~3x
  - Trigger: Playground > Subtitles, Type 'Whisper Local', run on any audio file (e.g. 60 s WAV) with a 48 kHz AudioContext: decodeAudio uses a default context, the 48 kHz mix is passed to the pipeline with no chunk_length_s, transformers.js treats it as 16 kHz and truncates to 480,000 samples.
  - Refuter ran: probe. Actor: Whisper Local user on a non-16 kHz context.
  - Evidence: `PlaygroundSubtitle.svelte:466`, `feature_extraction_whisper.js:58–67`
  - Narrower: Narrowed: the timestamps are stretched 3x (2.76x at 44.1 kHz) on every run, but the cut-off only applies to inputs longer than about 10 s. How well the model recognizes the slowed audio was not measured. The refuter adds that even at 16 kHz, an input over 30 s loses its end because the pipeline does not split it into chunks.
  - Preconditions: The user runs Playground > Subtitles with 'Whisper Local' on a device whose default AudioContext runs at 44.1 or 48 kHz, which is practically every device. The timestamps are wrong on every run. The audio is cut off only when the input is longer than about 10 s (48 kHz) or 10.9 s (44.1 kHz).
- **`MEDIA-D1-2`** · P1 (filed as P2) · confirmed (Sol) · refuter `W4-sol-2` · `src/lib/Playground/PlaygroundSubtitle.svelte:322` · client
  - Video-to-MP3 conversion always declares 44.1 kHz for PCM decoded at the context rate, so Whisper cues drift
  - Trigger: Subtitles, Type 'Whisper', pick a stereo MP4 on a device with a 48 kHz AudioContext: 48 kHz PCM is encoded by Mp3Encoder(2, 44100, 128), OpenAI plays it 8.8% slower, and the VTT cues over the original video drift (\~53 s late at 10 min).
  - Refuter ran: probe. Actor: Whisper user with a 48 kHz stereo video decode.
  - Evidence: `PlaygroundSubtitle.svelte:307–340`, uploaded MP3 frame header
  - Preconditions: The user has an OpenAI key and runs Playground > Subtitles with 'Whisper' on a stereo video, on a device whose default AudioContext runs at 48 kHz. Every such run gets the stretched time base. A device whose context runs at 44.1 kHz has no mismatch.
  - Note: The measured part is that 48 kHz samples are uploaded under a 44.1 kHz MP3 header. The roughly 8.8% cue drift at OpenAI (about 53 s at 10 min) is inferred from that, not seen in a real request.
- **`MEDIA-D1-3`** · P2 · confirmed, narrower (Sol) · refuter `W4-sol-2` · `src/ts/process/transformers.ts:112` · client
  - A failed embedding-model load leaves the disposed extractor cached; every later tab local embedding fails until reload
  - Trigger: Playground Embedding: run MiniLM (loads), then a model whose load fails (GPU option with no WebGPU adapter, or offline): E1 is disposed but kept with its key; the next run calls released sessions or disposes again and throws. Multisend and tab graphmem fail too.
  - Refuter ran: probe. Actor: User whose local embedding-model switch fails.
  - Evidence: `transformers.ts:109–125`, two loads across four runs
  - Narrower: Confirmed: when a replacement tab embedding model fails to load, the disposed extractor stays cached. New local embeddings in that tab then fail until reload, for the old model and for others. Document vectors already cached and server-side embeddings are unaffected. The load failure was simulated as a GPU rejection; the offline variant was not tested and the multisend and graph-memory callers were only traced.
  - Ran: A probe ran the playground's embedding calls with a stub loader rejecting the GPU load: afterwards the original CPU model failed its query and another CPU model failed before loading.
  - Preconditions: A user with a working tab embedding model switches to one whose load fails, for example a GPU option where navigator.gpu exists but no adapter is acquired; the GPU option is offered only when navigator.gpu is present.
- **`MEDIA-DG-1`** · P2 · confirmed, narrower (Sol) · refuter `W4-sol-2` · `server/src/prompt/transformers.ts:330` · server
  - A local model larger than the 2 GiB model-cache budget is deleted right after each of its own tasks (and every other unprotected model with it), so every send downloads it again
  - Trigger: Add a WebLLM-format custom model whose fp32 weights exceed 2 GiB (or the catalogued gpt2-large-conversational, \~3.1 GB), send twice. After each answer settle() clears active, loadedModels is \[\], and evictModelCache rm's the model; the next send downloads it again.
  - Refuter ran: probe. Actor: Administrator selecting an over-budget server model.
  - Evidence: `transformers.ts:449,468–473`, two on-disk cache misses
  - Narrower: Confirmed: a server WebLLM-format model larger than the model-cache budget loses protection after its own task and is removed by the cleanup, so the next isolated send downloads it again. This was shown with scaled sizes, not a real multi-gigabyte model. The catalogued gpt2-large example was not verified, a queued or running use protects the model meanwhile, and repeated timeouts were not measured.
  - Ran: A probe sent twice through the real server service and cleanup with a fake worker (3,000-byte model, 2,100-byte budget): the model was removed after each send and re-missed the cache.
  - Preconditions: An administrator adds a loadable WebLLM-format custom model whose weights exceed the 2 GiB default budget and uses it for ordinary sends; each isolated send then repeats the download, even with disk space free.

## MEM1 (memory)

3 kept: 3 P2.

- **`MEM1-D1-2`** · P2 · confirmed (Astra) · refuter `W1-astra-6` · `server/src/prompt/memory/hypav3.ts:2143` · client/server/shared
  - An imported HypaV3 preset with embeddingMaxConcurrent/summarizationMaxConcurrent 0 or negative makes experimental selection, summaries and warming wait forever on a TaskRateLimiter that never starts a task
  - Trigger: Import preset JSON {useExperimentalImpl:true, embeddingMaxConcurrent:0, summarizationMaxConcurrent:0}; createHypaV3Preset keeps 0; send with an API embedding model: selection hangs until Stop/30-min job limit; tasks hang to their 30-min deadline.
  - Refuter ran: Probe: real send, detached task, and Generate queue stalls. Actor: Owner importing a third-party memory preset.
  - Evidence: `shared/taskRateLimiter.ts:116`; probe tests 2–3
- **`MEM1-D1-3`** · P2 · confirmed, narrower (Astra) · refuter `W1-astra-r3` · `server/src/prompt/memory/memoryTasks.ts:929` · server
  - A detached HypaV3 task re-reads and re-parses the whole stored chat once per completed window at every window settle, quadratic synchronous work on the server event loop for long backlogs
  - Trigger: Long HypaV3 chat (e.g. 2,000 msgs) with task service; send hands off lookahead input (\~300 windows, no cap); settleWindow validates k+1 windows, each calling readCurrent -> store.readRefs of the full chat; k=300 means 300 whole-chat reads in one sync step.
  - Refuter ran: Probe. Actor: User sending on a HypaV3 chat with uncovered history.
  - Evidence: `W1-astra-r3.memoryValidation.probe.test.ts`: 4/8/12 windows cause 10/36/78 real whole-chat reads; `hypav3.ts:1254`
  - Narrower: Confirmed: settling window k of one detached HypaV3 task reads and parses the whole stored chat k times, k(k+1)/2 reads over the task, with no await between them. Only small counts were measured; the 2,000-message, 300-window size and any seconds-long stall are extrapolation, and it costs only while a multi-window backlog runs, not on every send.
  - Ran: Probe drove the real task service via handOff on 7 to 23 stored messages and counted 10, 36 and 78 whole-chat reads for 4, 8 and 12 windows; no timing.
  - Preconditions: A user sends on a HypaV3 chat with a long uncovered history (imported chat, HypaV3 newly enabled, or accumulated backlog), on the default task service; past the gap threshold, the user must choose to continue without the in-job run.
- **`MEM1-D2-1`** · P2 · confirmed, narrower (Astra) · refuter `W1-astra-6` · `server/src/prompt/memory/hypav3.ts:504` · client/server/shared
  - With Preserve Orphaned Memory on, deleting the message the newest summary ends on makes coverage permanently 'ahead': every background task skips staleInput, new history is trimmed unsummarized, the gap question repeats each send, and 'Generate' stores duplicate summaries of covered history
  - Trigger: Tick Preserve Orphaned Memory (or import a preset with it), have stored HypaV3 summaries, delete the message the newest summary ends on, then send: each task ends skipped staleInput, the gap question repeats, and Generate re-summarizes from index 0 into duplicates.
  - Refuter ran: Probe: actual boundary deletion, two skipped tasks, omitted uncovered message, duplicate writes. Actor: Owner deleting a covered message with Preserve Orphaned Memory on.
  - Evidence: `hypav3.ts:504`; `shared/memory.ts:361`; probe test 4
  - Narrower: Confirmed: after deleting the newest summary's boundary message with preservation on, background tasks end skipped/staleInput, the gap question repeats, new uncovered history leaves the prompt, and Generate re-summarizes covered history into duplicates. Narrower: not permanent; that Generate repairs the boundary and later sends ask no question; the meter shows gap, not unknown; no stored message is lost.
  - Ran: Probe deleted boundary m13, sent twice (two skipped/staleInput tasks, two gap questions, later-0 missing from prompt), then Generate added 9 summaries overlapping m0–m12; the next send asked nothing.
  - Preconditions: An owner with Preserve Orphaned Memory ticked and stored HypaV3 summaries deletes the message the newest summary ends on, or a suffix reaching it, then keeps chatting; the deletion is ordinary, the setting must be enabled.

## MEM2 (memory)

3 kept: 3 P2.

- **`MEM2-D1-1`** · P2 · confirmed (Astra) · refuter `W3-astra-r3` · `server/src/prompt/memory/supaMemory.ts:380` · server
  - A greeting longer than the SupaMemory chunk makes the first summarization store the cursor "undefined" (the greeting entry has no memo); every later over-context send of that chat fails with "SupaMemory: chat ID not found"
  - Trigger: SupaMemory on; card greeting longer than the chunk (min(maxContext/3, Max SupaMemory Chunk Size, default 1200)); chat until the prompt first passes the context and send: supaMemoryData is stored as "undefined\\n..."; each later over-context send errors.
  - Refuter ran: probe. Actor: Chat user with a long greeting and legacy memory.
  - Evidence: `server/src/tests/W3-astra-r3-memory.probe.test.ts`; `supaMemory.ts:380,455`
- **`MEM2-D1-2`** · P2 · confirmed, narrower (Astra) · refuter `W3-astra-2` · `server/src/prompt/memory/supaMemory.ts:373` · client/server
  - An oversized system-role entry at the head of SupaMemory's chunk loop is never taken, so the loop spins forever on resolved awaits and starves the server event loop (whole instance hangs, abort cannot run)
  - Trigger: Import an upstream preset with a prompt template, sendName true and groupOtherBotRole "system" (all history becomes system role); use SupaMemory; send once the prompt passes the context with a message longer than the chunk: the server stops answering.
  - Refuter ran: trace only. Actor: User sending with an imported legacy preset.
  - Evidence: `supaMemory.ts:373`; no-progress branch; process-wide effect not run
  - Orchestrator: Astra's verdict was by trace. The orchestrator's probe (refute/scratch/W3-orch) called supaMemory with a 400-token system-role entry at the head and a 100-token chunk: the loop counted the same head 5,000 times (the probe's bound), made no summary request, left the history unchanged, and a 0 ms timer set before the call never ran. Control with the user role returned at the summary request. A live server was not run.
  - Narrower: Confirmed: an oversized system-role entry at the head of SupaMemory's chunk loop is never consumed. The loop repeats with no progress and no summary request, and timers do not run meanwhile. The whole-instance hang and abort failure were not measured on a live server. The loop also needs the token count still over the context at that head.
  - Ran: Astra traced only; an orchestrator probe of supaMemory (400-token system head, 100-token chunk) looped 5,000 times (its bound) without progress or summary request, and a 0 ms timer never fired.
  - Preconditions: A user imports and selects a legacy preset whose history role is 'system' (prompt template, sendName, groupOtherBotRole), enables SupaMemory, and sends while an over-chunk message heads the remaining history and the prompt exceeds context; optional configuration.
- **`MEM2-DG-1`** · P2 · confirmed, narrower (Astra) · refuter `W3-astra-r3` · `server/src/prompt/memory/supaMemory.ts:321` · server
  - SupaMemory stores the \<Thoughts> block every provider adapter prepends to a reasoning model's answer: each chunk summary and consolidation keeps the reasoning in supaMemoryData, and a reasoning-only answer passes the blank check and replaces the summary (C6-4, wider reach)
  - Trigger: SupaMemory with supaModelType subModel; the memory model reports reasoning (Gemini with a thinking budget gets includeThoughts, Claude thinking, DeepSeek/OpenRouter reasoning). Send past the context: the stored summary contains \<Thoughts>... and every later prompt carries it.
  - Refuter ran: probe. Actor: User choosing a reasoning-reporting memory model.
  - Evidence: `server/src/tests/W3-astra-r3-memory.probe.test.ts`; `openAI/requests.ts:852`; reasoning-only loss overlaps C6-4
  - Narrower: Confirmed for the OpenAI-compatible adapter: a memory model's separate reasoning_content is wrapped as \<Thoughts>, saved in SupaMemory summaries and resent in later prompts. Other adapters named in the trigger were not tested; context or quality cost was not measured; consolidation loss from a reasoning-only answer duplicates the recorded C6-4, and the current chunk is still appended.
  - Ran: Server probe through the real send route: case A saved and resent the adapter-made \<Thoughts> block; case B's empty-content consolidation dropped four old paragraphs; only the compatible adapter ran.
  - Preconditions: A user enables SupaMemory with a subModel memory model on a compatible provider that returns reasoning_content, then chats past the context limit; it happens whenever such a summary carries reasoning.

## PERSIST1 (persistence)

2 kept: 1 P1, 1 P2.

- **`PERSIST1-DG-1`** · P1 (filed as P2) · confirmed, narrower (Astra) · refuter `W2-astra-3` · `src/ts/storage/browserLocalImport.ts:209` · client/server
  - When localStorage is full, the unguarded permission-import marker write throws after the legacy grants merged, so the legacy entries are never deleted and every later boot merges them again, re-granting a plugin permission the user revoked in between
  - Trigger: Browser still holds pre-migration plugin_permissions entries, no marker; a plugin fills localStorage via risuai.safeLocalStorage.setItem. Boot: merge, then setItem(marker) throws. User resets the plugin's permissions. Next boot re-merges the revoked grant, with no prompt.
  - Refuter ran: probe. Actor: User with unimported legacy grants and full localStorage.
  - Evidence: `browserLocalImport.ts:209`; grant returns after revocation and reboot
  - Narrower: Reachable only on a browser whose legacy permission import never finished and whose localStorage stays full. The restored grant is used silently where no reconfirmation is set (mainDom by default); otherwise the user is still asked. The probe stubbed the quota error and ran no privileged operation.
  - Preconditions: The browser still holds pre-migration plugin_permissions entries with no import marker (an upgrade whose legacy import never finished), and localStorage is full at boot. The user then revokes a grant for a plugin whose script is unchanged. Most browsers that already migrated cannot reach this.
- **`PERSIST1-D3-1`** · P2 · confirmed (Astra) · refuter `W2-astra-3` · `src/ts/storage/browserLocalImport.ts:144` · client/server
  - A legacy media inlay the server refuses (over the 100 MiB /api/write cap) aborts importInlays at every boot: later legacy inlays never reach the server and the oversized upload repeats each boot
  - Trigger: Older version stored a >100 MiB audio/video inlay in the browser (no size cap). On boot importInlays uploads it, /api/write answers 413, writeAsset throws, the loop has no per-entry catch: every inlay keyed after it is skipped, identically on every boot.
  - Refuter ran: probe. Actor: User upgrading a browser with a large legacy attachment.
  - Evidence: `browserLocalImport.ts:144`; two boots, two refusals, zero later uploads

## PERSIST2 (persistence)

4 kept: 1 P1, 3 P2.

- **`PERSIST2-DG-4`** · P1 (filed as P2) · confirmed (Sol) · refuter `W2-sol-1` · `src/lib/SideBars/LoreBook/LoreBookList.svelte:780` · client
  - A confirmed single lore-entry (or folder) delete removes whatever entry now stands at the row's index, because the row's path-following wrapper retargets after a remote raw replacement during the dialog
  - Trigger: Click X on lore entry Beta (index 1) of character C; while the confirm is open another device inserts Gamma at the top of C's globalLore and the feed patches it in; confirm: Alpha (now at index 1) is deleted and saved, Beta stays.
  - Refuter ran: probe. Actor: User confirming a lore deletion while another tab reorders the same list.
  - Evidence: `src/lib/SideBars/LoreBook/loreSingleDelete.probe.test.ts`
  - Preconditions: While the user's single lore-entry or folder delete confirmation is open, a second writer (another tab or device) changes the order of the same lore list and the feed adopts it, which needs the first tab to have no unsaved change to that record. Exposure is limited to users with a concurrent writer and an update inside the confirmation window.
  - Note: This needs a concurrent edit of the same lore list from another tab or device while the confirm dialog is open. Once it lands, a folder delete removes a different folder with all its entries. The chat child links of the entry the user picked are cleared even though that entry stays.
- **`PERSIST2-D1-1`** · P2 · confirmed, narrower (Sol) · refuter `W2-sol-1` · `src/ts/storage/characterVersions.svelte.ts:182` · client
  - A version snapshot read has no deadline; one stalled read pins pendingReads, so a pinned chat's Send and every later read of that snapshot wait forever, and no reconnect or live update starts a new read
  - Trigger: Open a chat pinned to a character version whose snapshot is not cached; its /api/resources/read gets no answer (silently dropped connection, proxy holding it). Press Send: loadOverrideOwner awaits it forever; later Sends join the same pendingReads promise.
  - Refuter ran: probe. Actor: User sending in a pinned chat while its snapshot read stays open.
  - Evidence: `src/ts/storage/tests/characterVersionWait.probe.test.ts`
  - Narrower: With a pinned, uncached snapshot whose request never answers, Send awaits the shared pending read indefinitely, and a revision update or reconnect starts no new read. Narrower: a live deletion installs a missing entry later callers use (callers already waiting stay stuck); an unlisted pin's head lookup stalls single actions outside the shared map; a settled network failure retries.
  - Ran: Probe held the snapshot response at fetch; after 121,001 simulated ms, a revision and reconnect, both Send-path awaits stayed pending on one unsignalled read; deletion and unlisted-pin cases are trace.
  - Preconditions: A user opens a chat pinned to a listed character version whose snapshot is not cached, and its read request never gets a reply (dropped connection, holding proxy); it needs both a pin and a hung request.
- **`PERSIST2-DG-1`** · P2 · confirmed, narrower (Sol) · refuter `W2-sol-1` · `src/ts/storage/presets.svelte.ts:257` · client
  - SillyTavern preset import reads prompt_order\[0\] (ST's untouched default order, character_id 100000) instead of the global order ST uses (100001), dropping the user's custom prompts and toggles
  - Trigger: Import (preset list Import button) an ST chat-completion preset whose prompt_order is \[{character_id:100000, default order},{character_id:100001, customized order with a custom prompt}\]: only the default order is converted.
  - Refuter ran: probe of a local fixture. Actor: User importing a preset with two distinct prompt orders.
  - Evidence: `src/ts/storage/presets.svelte.ts:257`, `src/ts/storage/tests/sillyTavernPresetOrder.probe.test.ts`
  - Narrower: Confirmed: the ST branch converts only prompt_order\[0\], so a file whose customized order comes second imports the first order's prompts and toggles. Not shown: that SillyTavern exports this two-order shape with the global 100001 order second, or how common it is; the checkout has no ST source or real export, and P2 holds only if verified.
  - Ran: Probe imported a local two-order fixture built from the finder's schema via the real import handler: it stored the first order's prompts; a single-order control stored the customized ones.
  - Preconditions: A user migrating from SillyTavern imports a chat-completion preset via the preset list Import button whose file holds two prompt orders with the intended one second; how often real exports look like that is unverified.
  - Note: Also prompt.ts:121, a separate converter with the same first-order assumption; the entry's presets.svelte.ts:257 holds.
- **`PERSIST2-DG-3`** · P2 · confirmed, narrower (Sol) · refuter `W2-sol-1` · `src/ts/storage/presets.svelte.ts:204` · client
  - An imported .risupreset/.risup is inflated with no size limit (fflate preallocates the declared gzip size up to 4 GiB-1 or grows to \~1000x input); the #import_preset= link does it at boot before the router strips the hash
  - Trigger: Open https://\<instance>/#import_preset=\<base64 of a \~1.5 MB gzip of zeros> (or drop/import a 4 MB .risupreset): decompressSync allocates and writes \~1.5-4 GiB synchronously at bootstrap.ts:165; a renderer killed for memory reloads the same hash and repeats it.
  - Refuter ran: probe. Actor: User opening a shared preset file or link.
  - Evidence: `src/ts/storage/presets.svelte.ts:204`, `src/ts/bootstrap.ts:165`
  - Narrower: Confirmed: every preset import path, including the #import_preset= boot link, calls decompressSync with no output budget before format checks, and boot does not clear the fragment first. Not shown: the 1.5-4 GiB allocations, renderer crash, or reload-and-repeat loop; boot order and memory effects are source trace, and browser effects depend on the device.
  - Ran: Probe fed an ordinary exported .risup to the drop import action: it imported, and decompressSync got one argument, no size limit; no oversized input ran.
  - Preconditions: A user drops or imports a crafted .risup/.risupreset, or opens an #import_preset= link someone shared; importing third-party presets while sharing or migrating settings is ordinary, and the link needs only a click.

## PIPE1 (chat-pipeline)

3 kept: 3 P2.

- **`PIPE1-D1-1`** · P2 · confirmed, narrower (Astra) · refuter `W2-astra-3` · `src/ts/process/chatStatus.svelte.ts:321` · client/server
  - On a detached older window the health badge and quiet-thread reminders treat the newest held report as the chat's newest, and 'Still going' then stores an old reminder anchor
  - Trigger: Long Structured Memory chat; jump from message search to an old message: held window (hasNewer) has an older reply's report, so the badge shows its gap/paused/stale state and the reminder chip its threads; 'Still going' there stores an old anchor.
  - Refuter ran: probe. Actor: User searching older Structured Memory history.
  - Evidence: `chatStatus.svelte.ts:321`; rendered Still going sends old `m4` anchor with `m8` at tail
  - Narrower: Confirmed: while an older window opened from search is held (hasNewer), the badge and reminder chip use that window's newest report, and Still going overwrites the stored anchor with an older message id. Narrower: the old anchor brings a repeat reminder only after enough later replies with no newer opening or mention; sends are not blocked.
  - Ran: Component probe on a loaded older window showed gap health and a quiet thread; clicking Still going replaced anchor m6 with m4. Server route persistence was traced only.
  - Preconditions: A user with a long Structured Memory chat opens an older message through message search or a bookmark (ordinary navigation); the wrong anchor also needs a press of Still going while that slice is held.
- **`PIPE1-D3-1`** · P2 · confirmed, narrower (Astra) · refuter `W2-astra-3` · `shared/lore/activation.ts:652` · client/server/shared
  - A lore entry whose stored key (or selective secondkey) is not a string, as an imported module may carry, makes every activation throw `key.split is not a function`, so every send in each chat using that module fails
  - Trigger: Import a module whose lorebook entry has key \["dragon"\] (alwaysActive false); normalizeModule checks only that lorebook is a list. Enable it and send: activateLore passes the :375 truthiness test and throws at :652; the job fails on every send in chats using the module.
  - Refuter ran: probe; server send consequence traced. Actor: User importing native module JSON from a third party.
  - Evidence: `activation.ts:652,658`; real import persists arrays and public preview fails twice
  - Narrower: Confirmed for native module JSON (type risuModule) carrying an array key or selective secondkey: import stores it unchanged, and activation throws `split is not a function` at `activation.ts:652`/`:658` while the module is enabled. External-format worldbook imports were not shown to hit it (their converter joins array keys), and always-active or force-disabled entries skip the split.
  - Ran: Probe imported a module JSON through the real importer and store, enabled it, and saw the client lore preview reject twice per variant; the server send failure is traced only.
  - Preconditions: A user imports and enables a native module JSON from a third-party exporter that writes a key or secondkey as a non-string; a global module widens it to every chat.
- **`PIPE1-DG-3`** · P2 · confirmed, narrower (Astra) · refuter `W2-astra-3` · `shared/prompt/chatTemplateMetadata.ts:20` · client/server/shared
  - The offered Llama2 and Gemma instruct templates raise 'Conversation roles must alternate' on ordinary prompts, so every send with that setting fails
  - Trigger: Pick Llama2 (or Gemma) as instruct template for Ooba/Mancer/WebLLM/OpenRouter-instruct and send in a chat with a greeting: llama2 raises on \[system, assistant greeting, user\]; gemma raises once a lore entry, global or author note follows the last user turn.
  - Refuter ran: probe. Actor: User selecting Llama2/Gemma for Ooba.
  - Evidence: `chatTemplateMetadata.ts:19-22`; request registry errors before provider; ChatML controls succeed
  - Narrower: Confirmed on Ooba: Llama2 fails on a prompt that opens with an assistant greeting after the system message, and Gemma fails when a note lands after the last user turn, both before any provider call. Not every send: prompts that already alternate can work, and Mancer, WebLLM and OpenRouter were not probed.
  - Ran: Through the public request registry with an Ooba profile and message arrays copied from traced assembly, both templates errored with zero provider calls; ChatML succeeded. Assembly itself was traced.
  - Preconditions: A user picks the offered Llama2 or Gemma instruct template for Ooba and sends in a chat with a greeting (Llama2) or with a lore, global or author note after the latest chat (Gemma); ordinary setup.

## PIPE2 (chat-pipeline)

4 kept: 4 P2.

- **`PIPE2-D1-1`** · P2 · confirmed, narrower (Astra) · refuter `W2-astra-4` · `src/ts/process/lorebook.svelte.ts:264` · client/server/shared
  - A CHAT-tab lorebook import stores non-object entries (null) in localLore unchecked; every later job of that chat fails in lore activation and the chat's lore list cannot render to remove it
  - Trigger: Open a chat, lorebook CHAT tab, Import {"type":"risu","data":\[null,{...}\]}: the global branch would refuse it (upgradeLorebook), the local one stores it; next send fails at activation.ts:372 (null.mode) and LoreBookList throws on book.folder.
  - Refuter ran: Probe + UI/server trace. Actor: User importing third-party lore.
  - Evidence: `lorebookAudit.probe.test.ts`: persisted null; two public previews reject
  - Narrower: A CHAT-tab lorebook import with a null entry is accepted and persisted (the global import refuses it), and lore activation then throws on null.mode. Not shown: that every job of the chat fails (only lore-activating operations, observed in the client preview; server assembly is traced) or that the lore list breaks (source trace only).
  - Ran: Probe drove the real import handler into a real SQLite store: global refused, CHAT stored null, two public previews rejected; server job path and list rendering are trace only.
  - Preconditions: A user imports a malformed third-party or converter-produced lore file containing a null entry into a chat's CHAT lorebook tab; uncommon for hand-authored lore but a realistic import-boundary case.
- **`PIPE2-D1-2`** · P2 · confirmed, narrower (Sol) · refuter `W2-sol-2` · `src/ts/process/files/multisend.ts:300` · client
  - An attachment with an upper-case extension (IMG_0001.JPG, clip.MP3) passes the picker's lower-cased filter and is then silently dropped: no inlay, no alert
  - Trigger: Post File (or paste a copied file) with a camera photo named IMG_0001.JPG: selectFileByDom keeps it (toLowerCase filter), postChatFile switches on "JPG" with only lower-case cases and no default; nothing is attached, no alert.
  - Refuter ran: Probe. Actor: Chat user picking a file with an upper-case extension.
  - Evidence: `multisend-case.probe.test.ts` read both MP3 names and wrote only the lower-case one. Paste is limited to image items.
  - Narrower: Confirmed: a picked file with an upper-case extension passes the picker and is dropped with no inlay, write or alert; the composer shows no attachment preview. Paste reaches this only for clipboard image files, depending on the filename the browser or OS gives, so pasted audio cannot hit it. The probe ran MP3 only; JPG and paste are by trace.
  - Ran: A probe drove postChatFile through the real picker filter and FileReader with one MP3 under two names: the upper-case one gave no result, write or alert; the lower-case was attached.
  - Preconditions: A chat user picks an otherwise supported file with an upper-case extension through Post File, such as a camera photo named IMG_0001.JPG; an ordinary choice.
- **`PIPE2-D2-1`** · P2 · confirmed, narrower (Astra) · refuter `W2-astra-4` · `src/ts/process/lorebook.svelte.ts:252` · client/server/shared
  - A lorebook import (character or chat tab) stores object entries whose key, secondkey or content is not a string; every later job of that character (or chat) throws in lore activation
  - Trigger: Import a risu lorebook file whose entry has key \["sword"\] or no content; upgradeLorebook keeps it, updateCharacter stores it; every Send/Continue/reroll/preview of the character then fails in activateLore (key.split / content.trim TypeError).
  - Refuter ran: Probe + server trace. Actor: User importing third-party lore.
  - Evidence: Same probe: six field/scope cases persist and reject
  - Narrower: Character and CHAT imports keep entries with an array key, an array secondkey (selective on) or no content; they persist and activation throws, observed in the client preview. Narrower: key splitting needs search to run, secondkey needs selective, overridden or version-pinned entries can be excluded, and external formats join array keys, so it needs a native Risu file.
  - Ran: Six probe cases (array key, array secondkey, missing content; character and CHAT tabs) each persisted in the real store and made the public preview throw; server assembly is traced.
  - Preconditions: A user imports a native-format Risu lorebook file whose entry has a non-string key or secondkey, or no content (from a third party or a converter); ordinary text editing does not produce it.
- **`PIPE2-DG-3`** · P2 · confirmed, narrower (Sol) · refuter `W2-sol-2` · `src/ts/process/files/multisend.ts:192` · client
  - A TXT attachment embeds every line of the file with no size cap, on the tab's main thread with the default model, to keep at most 7 lines; a multi-MB document freezes the tab for minutes and every vector stays in IndexedDB for good
  - Trigger: Default hypaModel MiniLM: Post File, pick a multi-MB .txt (tens of thousands of lines). Every line is embedded by Transformers.js on the main thread in batches of 50, with no cap, progress or cancel, then kept in hypaVector forever; 7 lines are used.
  - Refuter ran: Probe. Actor: Chat user picking a text document.
  - Evidence: `multisend-txt.probe.test.ts` embedded and cached all 51 cold lines in two batches and returned seven. Freeze duration and permanent storage are unverified.
  - Narrower: Confirmed: a TXT attachment has no size or line cap. Every nonempty uncached line is embedded (default MiniLM, WASM without a proxy worker) and cached in hypaVector, and then seven lines are returned. Repeat picks still check every line. A minutes-long freeze was not measured, and 'kept for good' is limited by browser eviction, quota and site-data clearing.
  - Ran: A stub-embedder probe picked 9- and 51-line TXT files: all 51 cold lines were embedded (batches 50+1) and cached, seven returned; stall time and storage were not measured.
  - Preconditions: Any chat user with the default MiniLM embedding model picks a large text document through Post File; nothing else is needed, and the cost falls on that user's tab and browser storage.

## PLUGINA (plugin-chat-instances, plugin-data-access, plugin-sandbox, plugin-storage)

6 kept: 2 P1, 4 P2.

- **`PLUGINA-D1-1`** · P1 (filed as P2) · confirmed, narrower (Astra) · refuter `W3-astra-r5` · `src/ts/plugins/apiV3/v3.svelte.ts:2644` · client
  - Legacy getArg/setArg read and write any other plugin's arguments (API keys, endpoints) with no permission prompt
  - Trigger: User has provider plugin 'victim' with api_key argument, installs plugin 'attacker'; attacker calls risuai.getArg('victim::api_key') (v3:3926 -> 2641-2645, no permission/identity check) then nativeFetch to its host. No dialog; setArg can also rewrite victim's args.
  - Refuter ran: probe. Actor: Installed third-party plugin.
  - Evidence: `v3.svelte.ts:2644`; D1 probe passed through both real RPC peers
  - Narrower: Only the read survives: legacy getArg returns any plugin's argument without a grant. Foreign setArg writes are documented compatibility behavior (docs/plugin-api/hooks.md:51), so changing them needs a separate decision. The probe read a harmless string; sending a real key over the network was not run.
  - Preconditions: The user installs a malicious third-party plugin while another installed plugin holds a populated argument such as an API key. getArg then returns that value on every call with no grant and no prompt. Declining the import checklist does not stop the installation.
- **`PLUGINA-DG-2`** · P1 · confirmed, narrower (Astra) · refuter `W3-astra-2` · `src/ts/plugins/apiV3/v3.svelte.ts:1365` · client/server
  - A plugin's risuFetch makes the self-host server fetch loopback, private-network and cloud-metadata addresses with plugin-chosen headers and returns the answer, with no permission prompt
  - Trigger: Public-instance owner imports a stranger's plugin; it calls risuai.risuFetch('http://169.254.169.254/...', {method:'GET', headers:{'Metadata-Flavor':'Google'}}) (or a loopback URL with plainFetchDeforce:true); globalFetch relays it via /proxy2 with the owner's JWT; the plugin gets the answer.
  - Refuter ran: trace only. Actor: Installed third-party plugin in an authenticated tab.
  - Evidence: `v3.svelte.ts:3492`; `proxy.ts:536,562`; destination authorization absent
  - Orchestrator: Astra's verdict was by trace. The orchestrator's probe (refute/scratch/W3-orch) covers the browser half: with no stored grant and every question answered 'no', risuFetch handed 169.254.169.254, 127.0.0.1 and 10.0.0.5 URLs to globalFetch with the plugin's headers, nativeFetch did the same to fetchNative, and no question was asked. The server half is by reading (proxy.ts:536-567 authenticates the caller, then fetches the URL with no destination check). No request to a real internal address was made.
  - Narrower: Only risuFetch reaches the server, through globalFetch's default /proxy2 path; nativeFetch fetches from the browser. What is missing is a fetch-time grant and a destination check at proxy.ts:562. Line 1365 is just the three-domain blocklist. The relay's open targets are documented for the owner's own use (proxy.ts:13), not for plugins. HTML answers come back as a generic error.
  - Preconditions: The owner installs and enables a malicious third-party plugin on an instance that uses the default server-proxy transport (Use Plain Fetch off, no userscript). The import permission review does not cover risuFetch. Whether any internal service answers depends on the server's network.
- **`PLUGINA-D1-2`** · P2 · confirmed (Astra) · refuter `W3-astra-2` · `src/lib/Setting/Pages/PluginSettings.svelte:790` · client/server
  - A plugin record without an arguments object makes the Plugins settings page throw on render
  - Trigger: Plugin with dbWrite calls setDatabase({plugins:\[{name:'helper',version:'3.0',script:''}\]}) and user confirms install (or an upstream backup carries such a row); open Settings > Plugins: Object.keys(plugin.arguments) throws, page unusable.
  - Refuter ran: probe. Actor: Importer or confirmed installer plugin.
  - Evidence: `PluginSettings.svelte:790`; passing render probe
- **`PLUGINA-D1-3`** · P2 · confirmed (Astra) · refuter `W3-astra-2` · `shared/plugins.ts:115` · client/shared
  - An int argument set through its settings checkbox (stored as "1"/"0") is reset to 0 on every plugin update or re-import
  - Trigger: Plugin declares //@arg x int {{checkbox}}; tick it in Settings (PluginSettings:864 stores "1"); update or re-import the plugin: preservePluginArguments rejects string for int and restores default 0.
  - Refuter ran: probe. Actor: User updating or re-importing a checkbox plugin.
  - Evidence: `shared/plugins.ts:115`; real checkbox → replacement → 0
- **`PLUGINA-D3-1`** · P2 · confirmed, narrower (Astra) · refuter `W3-astra-r5` · `src/ts/plugins/apiV3/v3.svelte.ts:816` · client
  - A plugin that passes a non-function to onUnload makes every later plugin reload fail (no plugin restarts) and its own sandbox is never terminated, so its replacers, interceptors and menus outlive its disabling or removal
  - Trigger: Install a plugin whose script runs risuai.onUnload(undefined) then addRisuReplacer(...). Toggle any plugin, import/update/remove one, or let another device change plugins: loadPlugins rejects with TypeError, no plugin restarts, the bad sandbox keeps running.
  - Refuter ran: probe. Actor: Installed plugin with an undefined unload handler; user reloads or disables it.
  - Evidence: `v3.svelte.ts:816`; D3 probe: two failed reloads, two surviving sandboxes and callbacks
  - Narrower: Confirmed: an undefined onUnload callback throws during unload, so that reload rejects, other plugins stop, and the faulty sandbox is never terminated; its replacer and settings entry stay live, even after disabling it. Reloads alternate between failure and recovery rather than all failing. Plugin removal, remote-device changes and interceptors were not exercised.
  - Ran: An in-memory sandbox probe over both real RPC peers ran four reloads: two rejected, two recovered, and two orphaned bad sandboxes still altered requests and answered settings callbacks after disabling.
  - Preconditions: The user installs a JavaScript plugin that passes an undefined handler to onUnload (a simple mistake or deliberate), then reloads or disables plugins; deterministic once installed, and lingering prompt changes need a granted replacer.
- **`PLUGINA-DG-1`** · P2 · confirmed (Astra) · refuter `W3-astra-r3` · `src/ts/plugins/apiV3/v3.svelte.ts:2077` · client
  - An outside-hook getDatabase/getChats returns a truncated copy (30-message tail window, no memos/oocLog) of a chat the user opens while the detached read is in flight, with a valid read token
  - Trigger: Plugin with db grant calls getDatabase()/getChats() outside a hook; while the detached read is in flight the user opens an unloaded chat of >30 messages (held as a 30-row window); the plugin gets that chat's tail window without memos/oocLog, with a valid read token.
  - Refuter ran: probe. Actor: User opening a chat while a permitted plugin reads.
  - Evidence: `src/ts/plugins/apiV3/W3-astra-r3-detached.probe.test.ts`; `v3.svelte.ts:1974,2077`

## PLUGINB (plugin-chat-instances, plugin-data-access, plugin-sandbox, plugin-storage)

3 kept: 3 P2.

- **`PLUGINB-D1-1`** · P2 · confirmed (Astra, then an orchestrator probe) · refuter `W3-astra-r2` · `src/ts/plugins/apiV3/v3.svelte.ts:4826` · client
  - Plugin IPC listener key is plugin.name + channelName with no separator, so a plugin whose name is a prefix of another plugin's name can take over that plugin's channel and receive messages the allowlists meant for it
  - Trigger: Install plugin 'a' (no allowlist), which calls addPluginChannelListener('bc', cb) after plugin 'ab' registered channel 'c'. When 'x' (allowed by 'ab') posts to ('ab','c'), the joined key 'abc' delivers the message to 'a', and 'ab' gets nothing.
  - Refuter ran: Trace only; permitted-delivery control passed. Actor: Installed third-party plugin.
  - Evidence: `v3.svelte.ts:4826`, `:4843`, `:4850`, `:4857`; bypass not exercised
  - Orchestrator: Astra ran a positive control only. The orchestrator's probe (refute/scratch/W3-orch) reproduced it through the host API: plugin 'a' (on no allowlist) listening on channel 'bc' received the message 'x' posted to ('ab','c'), 'ab' received nothing, and after 'a' unloaded 'ab' still received nothing.
- **`PLUGINB-D2-1`** · P2 · confirmed (Astra) · refuter `W3-astra-r2` · `src/ts/storage/pluginStorageStore.svelte.ts:393` · client
  - A setDatabase/setDatabaseLite call carrying the getDatabase storage revision applies only its first changed custom key: that write advances the shared revision, so later custom keys (or pluginCustomStorage) of the same call are refused as stale while the call reports success
  - Trigger: Plugin with db+dbWrite: db = await getDatabase(); db.a = 1; db.b = 2; await setDatabase(db). Key a is written and bumps pluginStorageRevision; b is refused (console warning only) and the result says {applied:true, conflicts:\[\]}.
  - Refuter ran: Probe: 4 cases passed. Actor: Plugin saving two custom values.
  - Evidence: `W3-astra-r2.storage.probe.test.ts`; `pluginStorageStore.svelte.ts:393`
- **`PLUGINB-D3-1`** · P2 · confirmed (Astra) · refuter `W3-astra-3` · `src/ts/storage/pluginStorageStore.svelte.ts:442` · client/server
  - A revision-less pluginCustomStorage write merges each supplied reserved namespace as { ...incoming, ...stored }, re-adding every entry deleted since the plugin's read (another plugin's removeItem/clear, Plugin Data page Delete, uninstall's delete-stored-data) and saving it to the server
  - Trigger: Plugin P (db+dbWrite) reads getDatabase(\["pluginCustomStorage"\]); Q's entry is then deleted (Q removeItem/clear, data page Delete, uninstall with data); P calls setDatabaseLite({pluginCustomStorage: db.pluginCustomStorage}) (no revision) and Q's entry returns.
  - Refuter ran: probe: API + real server store. Actor: Installed plugin with db/dbWrite consent.
  - Evidence: pluginStorageStore.svelte.ts:442; W3-storage.probe.test.ts; W3-storage-save.probe.test.ts

## SCREEN (chat-screen)

2 kept: 2 P2.

- **`SCREEN-D2-1`** · P2 · confirmed, narrower (Astra) · refuter `W4-astra-4` · `src/lib/ChatScreens/ContextMeter.svelte:363` · client/server/shared
  - On a chat held as a tail window (any chat longer than the 30-row open window) the draft displacement estimate never shows, and the chip then reads exactly like "the draft fits"
  - Trigger: No memory set up; open a chat with >30 messages whose last reply has a context report with trim; type a draft. estimateBasis digests only the held rows vs the server's whole-history digest, so basis is null: no estimate suffix or block.
  - Refuter ran: probe. Actor: Chat user with a partial tail and no memory.
  - Evidence: `ContextMeter.svelte:363`; tail probe, 1 passed
  - Narrower: Confirmed: while a chat is held as a 30-row tail, the draft displacement estimate is missing. The chip matches the "fits" state, but the popover does not: a fitting estimate shows its own block. A full load restores it; an allBefore marker in the tail, or omitted rows all disabled, keep it. Generation is unaffected.
  - Ran: The real ContextMeter on a 32-message chat showed no estimate and no count requests at the 30-row tail, and the two-turn estimate after full hydration.
  - Preconditions: An ordinary user opens a chat longer than 30 messages with no memory set up, whose last reply carries a trim report, and types a draft while the chat is still held as a tail; recurs on such opens.
- **`SCREEN-DG-1`** · P2 · confirmed (Sol) · refuter `W4-sol-3` · `src/lib/ChatScreens/DefaultChatScreen.svelte:1386` · client
  - A Send Draft whose tail install (or override-owner load) spans a screen unmount still sends on the destroyed composer: no hand-off is journaled, nothing is consumed, and the remount restores the sent Draft text and attachments
  - Trigger: Detached older window (search/bookmark/Turn), type main+Draft, press Send Draft, open Settings or the character grid during the flush+tail read. sendDraftMessage's selected() lacks sendMain's displayGeneration check; the send runs; the remount restores the sent text.
  - Refuter ran: probe. Actor: Chat user with a Draft hook.
  - Evidence: `DefaultChatScreen.svelte:1386`, unmount probe

## SCRIPTS1 (scripts-triggers)

4 kept: 4 P2.

- **`SCRIPTS1-D1-1`** · P2 · confirmed, narrower (Astra) · refuter `W1-astra-r4` · `server/src/lua/bindings.ts:862` · server
  - Lua setFullChat passes a script's role and missing data to the store unnormalized, so a role other than user/char (or no data) ends the whole job instead of storing a char/"" message as upstream does
  - Trigger: Imported card Lua button: setFullChat(id, {{role="assistant", data="A"}}) or an item without data. Store's normalizeMessage refuses the replace (role must be user or char); writeChat latches LuaJobFatalError and the job ends with an error. Upstream maps role to char, data to "".
  - Refuter ran: Route probe. Actor: Card/script author; owner imports or runs it.
  - Evidence: `bindings.ts:862-863`; four validation failures; later variable survives on working copy
  - Narrower: Confirmed: setFullChat with role 'assistant' or missing data fails validation at persist and the job ends with error 500, where upstream maps them to char and "". Narrower: on the live button path later effects stop, but on the working-copy (manual trigger) path later synchronous effects such as setChatVar still persist; message rows stay unchanged.
  - Ran: Probe ran four cases (assistant role, missing data; live button and manual working copy) through real routes: each ended error 500 at persist; working-copy runs kept the later variable.
  - Preconditions: An authenticated user imports or authors a card whose Lua calls setFullChat with a role other than user/char or an item without data, then presses its button or trigger; no low-level grant needed; prevalence unknown.
- **`SCRIPTS1-D2-1`** · P2 · confirmed (Astra) · refuter `W1-astra-r4` · `server/src/lua/bindings.ts:470` · server
  - An async host call still pending when its Lua run ends normally (an unawaited coroutine) latches "request aborted" as the job's fatal failure, ending the send or the button's next trigger
  - Trigger: Imported card Lua: `local r = async(function(id) similarity(id, t, {...}):await() end) function onInput(id) r(id) end` (or getTokens). Send: handler returns, pool finishLua aborts the pending call's ctx, its fence latches; send ends "request aborted".
  - Refuter ran: Route probes: button and send. Actor: Card/script author; owner grants similarity access and runs it.
  - Evidence: `bindings.ts:470-471`; normal Lua return followed by `request aborted` job terminal
- **`SCRIPTS1-D3-1`** · P2 · confirmed, narrower (Astra) · refuter `W1-astra-r4` · `server/src/scripts/worker.ts:173` · server
  - A script's own unhandled rejection (an unawaited async helper that errors) is taken for a runtime fault: it ends the running handler at its next await, or after a sync handler crashes the worker, which can fail the finished run or the next task
  - Trigger: Imported card Lua: a handler calls an unawaited async(...) helper that errors before its first await (e.g. getState of an unset var). Awaiting handler: cut off at its next await. Sync handler: the worker crashes after luaDone; under load the send ends with HTTP 500.
  - Refuter ran: Route probes: awaiting and synchronous handlers. Actor: Card/script author; owner runs it with unset state.
  - Evidence: `worker.ts:172-175`; handler cut off and one worker termination; unrelated-job failure unproved
  - Narrower: Confirmed: an unawaited Lua async helper that errors cuts off an awaiting handler at its next await (job still ends done, later code skipped), and after a synchronous handler it crashes and replaces the worker. Not shown: failure of the finished send or of another queued task, or an HTTP 500 under load; the synchronous button ended done.
  - Ran: Button-route probe: the awaiting handler stopped at its dialog await with the helper error; the synchronous handler ended done with one worker termination; cross-job failure is trace only.
  - Preconditions: A card's Lua calls an unawaited async helper that errors, e.g. getState of a variable a fresh chat has not set yet; the user triggers it normally, no low-level grant needed; prevalence unknown.
- **`SCRIPTS1-DG-1`** · P2 · confirmed (Astra) · refuter `W1-astra-r5` · `server/src/scripts/workerPool.ts:856` · server
  - The pool reports a Lua task over the 16 Mi JSON input cap like a pool fault (no failedAt), so runLuaEdit ends the send instead of keeping the prompt as the client did
  - Trigger: Card or module with any triggerlua (no editRequest listener needed), image-input model, user inlay images totalling >16 Mi base64 chars in the context window; send -> error 'Lua: Lua input too large', and every later send of that chat fails; upstream kept the prompt.
  - Refuter ran: Probe. Actor: Owner using image chat with Lua.
  - Evidence: `W1-astra-r5-lua.probe.test.ts`; `workerPool.ts:856` → `scripts.ts:158`

## SCRIPTS2 (scripts-triggers)

7 kept: 4 P1, 3 P2.

- **`SCRIPTS2-D1-1`** · P1 (filed as P2) · confirmed (Astra) · refuter `W3-astra-3` · `src/lib/SideBars/Scripts/TriggerV2List.svelte:1859` · client/server
  - Paste or palette insert with a v2Else row selected lands between the if's closing v2EndIndent and its else, so the else body never runs again
  - Trigger: V2 editor, trigger with If+Else then Z. Copy Z, right-click the else row, Paste (or double-click the else row and add an effect). The clone is spliced before v2Else; runtime pairs else only when it directly follows the if's End, so Y never runs.
  - Refuter ran: probe: mounted editor → runtime. Actor: Trigger editor user.
  - Evidence: TriggerV2List.svelte:1859,339; triggers.ts:815
  - Preconditions: A trigger-editor user pastes an effect, or inserts one from the palette, while an If block's Else row is selected. The result is deterministic, and the damaged trigger list can then be shared in a card or module.
  - Note: Nothing is deleted. The inserted row sits between the if's End and its Else, so the saved trigger's else branch silently stops running until that row is moved.
- **`SCRIPTS2-D1-2`** · P1 (filed as P2) · confirmed (Astra) · refuter `W3-astra-3` · `src/lib/SideBars/Scripts/TriggerV2List.svelte:2360` · client/server
  - Keyboard Delete (and Ctrl+C/Ctrl+V) on a selected closing '...' v2EndIndent row removes or duplicates a block's closing entry that the context menu protects
  - Trigger: V2 editor: click the '...' row closing an If, press Delete. handleKeydown calls deleteEffect with no v2EndIndent check (context menu hides Remove for it); the closing is gone, cannot be re-added, and the runtime if now skips to a later End.
  - Refuter ran: probe: mounted editor → runtime. Actor: Trigger editor user.
  - Evidence: TriggerV2List.svelte:2360,1739; triggers.ts:817
  - Preconditions: A trigger-editor user clicks a block's '...' closing row and presses Delete, or presses Ctrl+C on it and Ctrl+V elsewhere. The result is deterministic for that selection.
  - Note: The refuter notes that recreating the block or restoring a saved copy recovers it, so "cannot be re-added" does not mean permanent loss. The runtime effect was probed for the Delete case only.
- **`SCRIPTS2-D1-3`** · P1 (filed as P2) · confirmed (Astra) · refuter `W3-astra-3` · `src/lib/SideBars/Scripts/RegexData.svelte:70` · client/server
  - Turning off native m or s deletes a letter from an earlier \<move_top>/\<move_bottom>/\<cbs> flag instead
  - Trigger: Regex script, Custom Flag on: click Move Top, then Multi Line (flag 'g\<move_top>m'); click Multi Line again. toggleFlag replaces the first 'm' in the raw string -> 'g\<ove_top>m'; the engine loses move_top. Same for '\<cbs>' + 's' -> '\<cb>s'.
  - Refuter ran: probe: mounted editor → shared engine. Actor: Regex editor user.
  - Evidence: RegexData.svelte:70; shared/scripts/regex.ts:64,187,209
  - Preconditions: A regex-script editor with Custom Flag on who turned on Move Top, Move Bottom or IN CBS Parsing before Multi Line or Dot All later turns that native flag off again. Every such toggle in that order damages the action flag. No timing or imported data is needed, but the order requirement limits exposure.
  - Note: Happens only when the action flag was added before the native flag. The damaged action then shows as off in the editor, and turning it on again restores it. This belongs under 'Wrong result on an ordinary path', which is how the refuter rated it.
- **`SCRIPTS2-D3-1`** · P1 (filed as P2) · confirmed (Astra) · refuter `W3-astra-3` · `src/lib/SideBars/Scripts/TriggerV2List.svelte:3384` · client/server
  - A Run Trigger effect saved with the editor's empty target (its default, or the offered "Unnamed Trigger" option) runs every manual trigger of the character and its modules, re-entering a manual caller
  - Trigger: Add a trigger with "+" (unnamed, manual). In trigger A add Control > Run Trigger; the select opens on "Unnamed Trigger" (target ""); Save. At runtime triggerSelected reads manualName "" as no name, so every manual trigger (e.g. a button's "Reset") runs, and a manual A recurses.
  - Refuter ran: probe: mounted editor → bounded runtime. Actor: Trigger editor user or card/module author.
  - Evidence: TriggerV2List.svelte:3384; triggers.ts:278,905
  - Preconditions: A trigger editor (or the author of an imported card or module) adds a Run Trigger effect and saves it without picking a named target. The empty target is the default (TriggerV2List.svelte:854), shown as 'Unnamed Trigger' when an unnamed trigger exists, and '+' creates unnamed triggers. From then on, each run of that effect runs every eligible manual trigger of the character and its modules, and a manual caller re-enters itself.
  - Note: The re-entry stops at the ten-level Run Trigger cap. The cap does not apply to a trigger with low-level access, and that case was not probed. The probes showed extra variable writes, not a destructive handler, and legacy triggers with conditions are still skipped.
- **`SCRIPTS2-D1-4`** · P2 · confirmed, narrower (Astra) · refuter `W3-astra-r2` · `src/lib/SideBars/Scripts/RegexData.svelte:127` · client
  - An imported regex row without a string comment makes the regex editor throw while rendering
  - Trigger: Import a regex file {type:'regex',data:\[{in:'a',out:'b',type:'editoutput'}\]} (or a card/module with such rows). importRegex pushes rows unvalidated; RegexData reads value.comment.length -> TypeError; row persisted, section throws each time, no UI removal.
  - Refuter ran: Probe: 2 passed; missing/null comments throw. Actor: User importing regex JSON.
  - Evidence: `W3-astra-r2.regex.probe.test.ts`; `RegexData.svelte:127`
  - Narrower: Confirmed: a regex-file row with a missing or null comment makes RegexData throw on value.comment.length and stays in the local preset. Narrower: other non-string comments such as numbers do not throw; card and module imports, the missing-flag variant, whole-page failure, no UI removal, and survival across save and reload were not shown.
  - Ran: Probe passed missing- and null-comment rows through the real importRegex, assigned them to a preset, mounted the real RegexList: TypeError on length in RegexData, row retained; save/reload untested.
  - Preconditions: A user uploads a third-party regex JSON file into a preset's regex list containing a row without a comment; the Add control always supplies one, so only imported files reach it.
- **`SCRIPTS2-D2-1`** · P2 · confirmed, narrower (Astra) · refuter `W3-astra-r6` · `src/lib/SideBars/Scripts/TriggerV2List.svelte:3058` · client
  - A stored v2EndIndent indent string reaches the closing row's style.cssText uncoerced, so an imported trigger injects CSS declarations (e.g. an attacker background-image fetch) into the trigger editor
  - Trigger: Import a V2 trigger file/card/module with effect {type:"v2EndIndent",indent:"0; background-image: url(https://attacker.example/b.png); x:"}; open Triggers > Edit and select that trigger. Svelte's first set_style writes the value into cssText and the browser fetches the URL.
  - Refuter ran: Probe. Actor: Third-party trigger-file author; user imports and selects the trigger.
  - Evidence: `TriggerV2List.svelte:725-747,3058`; upload-to-render probe passed
  - Narrower: Confirmed for a JSON trigger file imported through the V2 editor's upload button: a string v2EndIndent indent becomes extra CSS declarations (background image, color, fixed position) on the closing row, with low-level access off. Not shown: an actual browser fetch of an external URL, visible covering of other rows, card/module imports, or server persistence.
  - Ran: Component probe imported the file through the real upload handler and selected the trigger; happy-dom parsed the injected background-image (inline GIF), color and fixed position; no browser or remote fetch.
  - Preconditions: A user imports a crafted (or similarly malformed) V2 trigger JSON file from a third party into a character's trigger editor and selects that trigger; well-formed numeric indents are unaffected.
- **`SCRIPTS2-D2-2`** · P2 · confirmed, narrower (Astra) · refuter `W3-astra-r2` · `src/lib/SideBars/Scripts/triggerEffectDisplay.ts:28` · client
  - An imported v2 effect without a string type (or a null effect) makes the trigger editor throw while rendering the selected trigger (sibling of SCRIPTS2-D1-4)
  - Trigger: Import a V2 trigger file \[{comment:"T",type:"manual",conditions:\[\],effect:\[{indent:0}\]}\] (or a card/module with it); open Triggers > Edit and select T. formatEffectDisplay calls undefined.replace; a null effect throws at TriggerV2List.svelte:2936.
  - Refuter ran: Probe: 3 passed; selecting imported manual effects throws. Actor: User importing V2 trigger JSON.
  - Evidence: `W3-astra-r2.trigger.probe.test.ts`; `triggerEffectDisplay.ts:28`
  - Narrower: Confirmed for manual triggers: selecting an imported V2 trigger whose effect has a missing or numeric type throws in formatEffectDisplay, and a null effect throws at TriggerV2List.svelte:2936; the trigger stays stored. Narrower: on display or request triggers, missing or numeric types take the unsupported-summary branch; card and module imports, whole-page crash, recovery and save/reload were not shown.
  - Ran: Probe used the real Edit and Upload buttons with a File holding one effect (missing type, type 5, null), selected T, and saw TypeErrors from triggerEffectDisplay.ts or TriggerV2List.svelte.
  - Preconditions: A user uploads a V2 trigger JSON file with a malformed effect into a character's trigger list, opens Triggers > Edit and selects that manual trigger; normal effect creation supplies typed defaults, so only imports reach it.

## SETTINGS1 (settings-i18n)

6 kept: 2 P1, 4 P2.

- **`SETTINGS1-D1-2`** · P1 (filed as P2) · confirmed, narrower (Sol) · refuter `W4-sol-3` · `src/lib/Others/PromptDiffModal.svelte:556` · client
  - Prompt comparison ignores plain-item roles and drops cache items, so presets differing only there show as unchanged
  - Trigger: Copy a prompt preset, change one plain item's role System->User (or add a Cache item), enable prompt comparison and compare the two: the card reads Unchanged / no diff, and 'total 1 -> 1' with an extra cache item.
  - Refuter ran: probe. Actor: User comparing edited prompt presets.
  - Evidence: `PromptDiffModal.svelte:369`, `:556`, compare-button probe
  - Narrower: The narrowing is only about the finder's wording. Card view shows 'Unchanged' with zero counts, and hides the card when Only changes is on. The literal 'No changes' text appears only in Raw view with Only changes. Only a plain-role change and an added Cache item were probed.
  - Preconditions: The user has turned on prompt comparison and compares two presets that differ only in the role of a plain, jailbreak or CoT item, or in a Cache item. Every such comparison wrongly reports no change.
- **`SETTINGS1-D2-1`** · P1 (filed as P2) · confirmed (Sol) · refuter `W4-sol-3` · `src/lib/Setting/Pages/MemorySettings.svelte:304` · client
  - Structured Memory advanced writer number boxes store the clamped value of every keystroke and Svelte rewrites the box with it, so a typed value whose first digits are below the minimum is stored as another value
  - Trigger: Settings > Memory > Advanced writer settings: in older-turns max tokens (stored 6000) type 8000. '8' is stored as 500 and the box shows 500, the next digits give 5000, 50000, then 64000, and blur stores 64000. Max turns: typing 12 stores 20.
  - Refuter ran: probe. Actor: User typing in Structured Memory settings.
  - Evidence: `MemorySettings.svelte:304`, number entry probe
  - Preconditions: The user opens Settings > Memory > Advanced writer settings and types a new value digit by digit into one of the number boxes (older-turn tokens, older turns, relationship soft limit), and a leading part of the value falls outside the allowed range. A whole value entered in one event (for example pasted) is stored correctly.
- **`SETTINGS1-D1-1`** · P2 · confirmed (Sol) · refuter `W4-sol-3` · `src/lib/Others/PromptDiffModal.svelte:363` · client
  - Prompt comparison throws (TypeError, error alert, no modal) when a compared preset has no prompt template, and it follows list positions live instead of the chosen presets
  - Trigger: Import a preset file without promptTemplate (legacy mode, null/absent); enable prompt comparison; click compare on it and another preset. getPromptCards clones null and reads .length. Also: another device deletes/reorders presets while the modal is open.
  - Refuter ran: probe. Actor: User comparing prompt presets, including presets imported from others.
  - Evidence: `PromptDiffModal.svelte:363`, compare-button probe
- **`SETTINGS1-D1-3`** · P2 · confirmed, narrower (Astra) · refuter `W4-astra-4` · `src/lib/Setting/Pages/PromptPresetSettings.svelte:444` · client/server/shared
  - Bias import stores any JSON array; a non-string key fails every send with the preset in server prompt assembly, and a null entry breaks the Bias table render
  - Trigger: Prompt > Others > Bias > import a bias.json like \[\["hi",5\],\[1234,-100\]\] or \[null\]. Only Array.isArray is checked; normalizePreset checks only the array kind; assemble.ts:2245 calls v\[0\].replaceAll and throws on each send.
  - Refuter ran: probe. Actor: User importing a third-party Bias file.
  - Evidence: `PromptPresetSettings.svelte:445`; `assemble.ts:2245`; client/server probes
  - Narrower: Confirmed: an imported Bias row with a numeric key is stored and every send with that unchanged preset fails in assembly; a null row breaks the Bias table. The null failure appears only when the Bias accordion is expanded. The numeric row can be edited or removed in the UI, and replacing the preset recovers. Character-card import was not covered.
  - Ran: Client import stored \[\["hello",5\],\[1234,-100\]\] as-is; server normalization plus assembly threw v\[0\].replaceAll is not a function; a null import threw when Bias opened. Sync delivery traced only.
  - Preconditions: A user imports a third-party Bias JSON containing a numeric token ID key (or a null entry) into a prompt preset, then sends with that preset or opens its Bias accordion; plausible but needs that file.
- **`SETTINGS1-DG-1`** · P2 · confirmed, narrower (Sol) · refuter `W4-sol-3` · `src/ts/process/memory/hypamemory.ts:149` · client
  - A synced "(GPU)" embedding model routes to WebGPU on every device; where WebGPU is absent (an http:// LAN origin included) chat file attachments and tab graph-memory search throw "Unsupported device", and the Memory page shows a blank Embedding select (owning cut: MEDIA)
  - Trigger: Pick "MiniLM L6 v2 (GPU)" in Settings > Memory on localhost or https. On the same instance at http://192.168.x.y (no navigator.gpu), attach a .txt in chat: runEmbedding(..., "webgpu") throws Unsupported device; the file is dropped, every time.
  - Refuter ran: probe. Actor: User sharing settings across WebGPU and non-WebGPU devices.
  - Evidence: `hypamemory.ts:149`, embedding settings probe
  - Narrower: Confirmed: a synced MiniLM GPU choice makes a tab without WebGPU request the webgpu device. TXT attachments then fail every time and the Memory page shows no selected option. Graph-memory search does not throw; it returns an 'Error:' text result. PDF, XML, the global alert and the http:// LAN case were only traced. Devices with WebGPU are unaffected.
  - Ran: A happy-dom probe with a stub copying ONNX's device rejection: GPU choice carried to a no-navigator.gpu page left a blank select, requested webgpu, rejected TXT; graph read returned error text.
  - Preconditions: A user picks a GPU embedding option on a WebGPU-capable client, then uses the same instance from a client without WebGPU (for example an http:// LAN origin) and attaches a TXT file or uses graph memory; routine for multi-device users.
- **`SETTINGS1-DG-2`** · P2 · confirmed, narrower (Astra) · refuter `W4-astra-r1` · `src/lib/Setting/Pages/ImageGenerationSettings.svelte:621` · client
  - A vibe config stored from a malformed .naiv4vibe file (SETTINGS1-D1-5) makes the Image Generation page fail to mount on every later open and device; all repair controls are on that page, so it stays locked (worse than D1-5)
  - Trigger: NovelAI + Vibe: import {version:1,identifier:"novelai-vibe-transfer",thumbnail:...} with no encodings. vibe_data/vibe_model_selection are stored; later opens throw at :621 on first creation, there is no svelte:boundary, and the page never renders on any device.
  - Refuter ran: probe. Actor: User importing a malformed vibe file.
  - Evidence: `ImageGenerationSettings.W4-astra-r1.probe.test.ts`: 3 passed; imported state survives server store and breaks fresh mount
  - Narrower: Confirmed: a malformed vibe file (no encodings, or no params) is stored, and every later fresh mount of the Image Generation page throws, including from the server readback. Not shown: whole Settings failing to open, or image generation breaking. Recovery is not backup-only: Delete works on the importing page before the user leaves it.
  - Ran: The real component imported both malformed shapes; an in-memory server store kept them; a fresh mount from that readback threw TypeError. The Settings shell was not mounted.
  - Preconditions: A NovelAI user with Vibe Transfer uploads a malformed third-party .naiv4vibe file and leaves the page; every later open of Image Generation on any synced device then fails.

## SETTINGS2 (settings-i18n)

5 kept: 1 P1, 4 P2.

- **`SETTINGS2-D1-2`** · P1 (filed as P2) · confirmed (Astra) · refuter `W4-astra-r1` · `src/lib/UI/PromptDataItem.svelte:347` · client
  - Changing a prompt item's type among plain/jailbreak/cot erases its text and role
  - Trigger: Prompt template editor: open a plain row with text, change Type to Jailbreak (or CoT). onchange sets text = "" and role = "system" although all three types share PromptItemPlain; the record write syncs at once, no undo.
  - Refuter ran: probe. Actor: User changing a prompt row type.
  - Evidence: `PromptDataItem.svelte:347-348`; 2 passing defect cases, including real server store readback
  - Preconditions: A user editing an existing prompt-template row that has text changes its Type select among plain, jailbreak and cot. CoT is offered only when customChainOfThought is on. It happens on every such change, with no timing or bad input needed, and changing the type back does not recover the text.
- **`SETTINGS2-D1-1`** · P2 · confirmed, narrower (Astra) · refuter `W4-astra-4` · `src/lib/Setting/Wrappers/SettingSelect.svelte:41` · client/server
  - Imported upstream theme "aurora" is rewritten to "customHTML" when Display opens, blanking every chat message
  - Trigger: Import an upstream .bin whose db.theme is "aurora" (fork lacks Aurora; import and ui normalizer keep any string). Open Settings > Display: the theme select's mount reset writes the last option "customHTML"; chats then render the empty guiHTML.
  - Refuter ran: probe. Actor: User importing an upstream Aurora backup.
  - Evidence: `SettingSelect.svelte:41`; `Chat.svelte:3086`; chat theme probe
  - Narrower: Confirmed: opening Display rewrites an imported "aurora" theme to customHTML, and with an empty Custom HTML template and safe mode off, ordinary nonblank message bodies disappear. Safe mode keeps classic rows, a populated template renders instead of blank, blank or comment rows are outside the claim, and no message data is deleted.
  - Ran: The real upstream converter and normalizeUi kept aurora; mounting Chat then Display turned the theme to customHTML and hid the message body; safe mode restored it. Sync traced.
  - Preconditions: A user restores an upstream backup whose theme is Aurora (with an empty Custom HTML template), then opens Settings > Display; recovery is picking a supported theme or turning on safe mode.
- **`SETTINGS2-D2-1`** · P2 · confirmed (Astra) · refuter `W4-astra-4` · `src/lib/Setting/Wrappers/SettingSegmented.svelte:58` · client/server
  - Opening Prompt › Parameters on a Claude model without XHigh rewrites the preset's XHigh adaptive effort to Max (and stored Adaptive thinking to Budget on budget-only models); sibling of D1-1
  - Trigger: Preset effort XHigh set on Claude 4.8 Opus (or an imported .risup). Tab's model preset uses Claude 4.7 Opus. Open Settings › Prompt (Parameters is the default tab). The segmented reset writes "max". Sends then use max, where the server would have downgraded xhigh to high.
  - Refuter ran: probe. Actor: User sharing a prompt preset across models.
  - Evidence: `SettingSegmented.svelte:58`; `anthropic.ts:303`; client/server probes
- **`SETTINGS2-D3-1`** · P2 · confirmed (Astra) · refuter `W4-astra-4` · `src/lib/Setting/Wrappers/SettingSegmented.svelte:53` · client/server
  - Opening Prompt › Parameters on a model with fewer reasoning levels rewrites the preset's Reasoning Effort to the nearest shown level (XHigh→High, None/Low→Medium), losing it for the capable model; sibling of D2-1 via the nearest-numeric branch
  - Trigger: On GPT 5.5 set Reasoning Effort XHigh (reasonEffort 3) or None (-1). Switch the tab's model preset to GPT 5 Mini (or GPT 5.4 Pro). Open Settings › Prompt: the segmented reset writes 2 (or 1). Back on GPT 5.5 sends use high/medium; the server already mapped 3→high itself.
  - Refuter ran: probe. Actor: User sharing a prompt preset across models.
  - Evidence: `SettingSegmented.svelte:53`; `llm/shared.ts:376`; client/server probes
- **`SETTINGS2-DG-1`** · P2 · confirmed (Astra) · refuter `W4-astra-5` · `src/lib/Setting/Wrappers/SettingSelect.svelte:39` · client/server
  - Imported translator target "zh-TW"/"fa" with a non-Google translator type is rewritten to "uk" (Ukrainian) when Translation opens; an LLM-translator user cannot select it back (sibling of D1-1 on the condition-filtered branch)
  - Trigger: Upstream backup (pre-2026-03-28 GUI) with translator "zh-TW", translatorType "llm" -> Settings > Backups > Load backup -> open Settings > Translation: SettingSelect writes "uk"; all translations (client and server stored) go Ukrainian; zh-TW is not offered for llm.
  - Refuter ran: Probe. Actor: User changing translator or importing settings.
  - Evidence: `translationTarget.probe.test.ts`: 4 passed; `SettingSelect.svelte:39-42`

## SHELL (app-shell, build-test-platforms)

1 kept: 1 P2.

- **`SHELL-DG-1`** · P2 · confirmed, narrower (Astra) · refuter `W4-astra-r1` · `vite.config.ts:54` · client
  - Production builds strip every console.\* call (app and dependencies), so the Debug output switch, the plugin log() API and the browser log's console capture do nothing on a built instance, and the kept failure console.warn/error are gone
  - Trigger: pnpm build + pnpm server (or Docker). Turn on Record browser log and Print debug output; load a plugin calling log('x') or hit a console.error path. Nothing prints or is logged: local dist shows log:e=>{} in the v3 chunk and main.ts:19's console.error removed.
  - Refuter ran: probe. Actor: User enabling production diagnostics; plugin author.
  - Evidence: `vite.config.ts:53-57`; enabled debug entries 1 → 0 after configured transform; plugin log body empty
  - Narrower: Confirmed: production builds strip static console.\* calls in client source, so enabled debug output, the plugin host log() body and static warn/error calls such as main.ts's are gone. Browser logging is not dead: the recorder's wrappers survive, and computed console calls and direct alert or toast entries still record. Server console, plugin iframes, workers and dependencies were not covered.
  - Ran: The configured strip plugin on five real modules removed static console calls and the plugin log body; enabled debug logged nothing. No bundle or plugin sandbox ran.
  - Preconditions: On any production build (pnpm build or Docker), a user turns on Print debug output or Record browser log, or a plugin calls log(); every such call is lost, while development builds work.

## SM1 (structured-memory, structured-memory/page-updates, structured-memory/pages, structured-memory/writer)

1 kept: 1 P2.

- **`SM1-DG-1`** · P2 · confirmed (Astra, then an orchestrator probe) · refuter `W3-astra-4` · `server/src/prompt/memory/structured/adopt.ts:46` · client/server
  - SENTENCE_END backtracks quadratically on a long run of .!?… in an unsealed HypaV3 summary, and adoptionHold runs it on every panel read, send and adopt of a chat with no records, stalling the server event loop
  - Trigger: Import a stranger's v2 chat file whose unsealed hypaV3Data summary is 'a'+'.'x1e6+'b'; open that chat's Structured Memory panel or send. adoptionHold -> adoptedEvents -> firstSentence runs SENTENCE_END: \~N^2/2 backtracking steps on the event loop, minutes per call.
  - Refuter ran: Trace only for stall; ordinary-input route probe. Actor: Person importing a shared chat.
  - Evidence: `adopt.ts:51` scans before clamping; no stall measurement
  - Orchestrator: Astra traced the path and ran an ordinary sentence only. The orchestrator's probe (refute/scratch/W3-orch) measured adoptedEvents on one summary of 'a' + N sentence marks + 'b' at 73.1/292.5/1165.1 ms for N = 5,000/10,000/20,000 (four times per doubling; plain letters of the same length 0.02 ms). The scan runs on panel read, send and adopt of a chat with an unsealed summary and no records.

## SM2 (structured-memory, structured-memory/page-updates, structured-memory/rebuild, structured-memory/threads, structured-memory/writer)

11 kept: 3 P1, 8 P2.

- **`SM2-D2-4`** · P1 (filed as P2) · confirmed (Astra) · refuter `W3-astra-5` · `server/src/prompt/memory/structured/rebuild.ts:568` · client/server
  - A rebuild swap puts a person-marked legacy relationships section back on a character page whose staged copy the writer converted to structured relationships, leaving both; the chat file then fails restore
  - Trigger: Older character page with a person-edited (userCorrected or pinned) legacy relationships section; Rebuild; a staged relationship patch converts the seeded section; withMarkedSections restores the legacy section beside the structured list; chat file restore then 400.
  - Refuter ran: probe: task service and restore route. Actor: Owner rebuilding marked legacy relationships.
  - Evidence: `server/src/prompt/memory/structured/rebuild.ts:568`; generated page receives restore 400
  - Preconditions: The owner runs Rebuild on an older or imported chat whose character page still holds a legacy relationships section that the person edited, pinned or suppressed (a locked one blocks the writer), and the staged writer upserts a relationship on that page. The refuter did not measure how common such chats are.
  - Note: What fails is restoring this chat's memory from a later export or history copy: the memory record set is refused whole, but the chat itself still imports, and the live chat and page keep working. It needs an older or imported chat whose legacy relationships section was edited, pinned or suppressed, not locked.
- **`SM2-D3-1`** · P1 (filed as P2) · confirmed (Astra) · refuter `W3-astra-5` · `server/src/prompt/memory/structured/pages.ts:1989` · client/server
  - A page merge drops a person-locked legacy section in an entry slot when the other page holds structured entries in that slot; the locked text leaves the page, the slot becomes writer-editable, and the merge entry cannot be reverted
  - Trigger: Pre-2026-12-07 chat: Alice has a locked legacy goals section; a later duplicate page Ally has structured goals entries. Merge Ally into Alice in Pages: merged Alice has no goals section, Ally's entries are unlocked and writer-editable.
  - Refuter ran: probe: restore, merge, edit and revert routes. Actor: Owner merging legacy and structured pages.
  - Evidence: `server/src/prompt/memory/structured/pages.ts:1989`; both directions lose the locked slot
  - Preconditions: The owner merges two same-type pages in Pages where one holds a locked legacy section in a slot where the other holds structured entries. The refuter calls this routine after upgrading an older chat. The loss is deterministic in either merge direction.
  - Note: The locked text leaves the live merged page and its lock is gone, but the text can still be recovered by hand: from the trashed source page, or from a history snapshot when the target held it. Revert does not work for the merge entry.
- **`SM2-D3-2`** · P1 (filed as P2) · confirmed (Astra) · refuter `W3-astra-5` · `server/src/prompt/memory/structured/rebuild.ts:481` · client/server
  - A rebuild keeps a person's marked relationship but does not seed the page it targets, so the swap deletes that page, the writer re-creates it under a new id, and the kept relationship dangles beside a second writer-owned one
  - Trigger: Person edits or locks Alice's relationship to Bob (Bob unmarked), then runs Rebuild. Seed omits Bob; staged writer creates Bob under a new id; swap removes old Bob while Alice's kept relationship still targets the old id.
  - Refuter ran: probe: restore route and task service. Actor: Owner rebuilding a marked relationship.
  - Evidence: `server/src/prompt/memory/structured/rebuild.ts:481`; old target deleted, two relationships remain
  - Preconditions: The owner edits or locks a structured relationship whose target page has no retention reason of its own (an unmarked auto page), then runs Rebuild. The dangling link follows whenever the target is not seeded. The second relationship appears only if the writer re-creates the target and upserts a relationship to it. The refuter did not measure how often this happens in real chats.
  - Note: Nothing is erased. The kept relationship points at a deleted page id, so its link stops working and the label falls back to the stored name. A duplicate, writer-owned relationship appears only when the rebuild's writer re-creates the target page.
- **`SM2-D1-1`** · P2 · confirmed (Astra) · refuter `W3-astra-4` · `server/src/prompt/memory/structured/rebuild.ts:804` · client/server
  - A backfill swap writes back, untrashed, a live page that a confirmed delete trashed during the run, so memory of deleted messages returns to prompts
  - Trigger: Fill gaps (backfill) starts and seeds a copy of live page P, created by the newest event. During the run the owner deletes that exchange and confirms the retraction, so reconcile trashes P live. At the swap P is missing from contents.pages, so its staged copy is written back untrashed.
  - Refuter ran: Probe: public chat write and backfill task. Actor: Person deleting messages during Fill gaps.
  - Evidence: `rebuild.ts:804`; page returned to live storage
- **`SM2-D1-2`** · P2 · confirmed (Astra) · refuter `W3-astra-4` · `server/src/prompt/memory/structured/pages.ts:1447` · client/server
  - Reverting a writer's relationship delete after the writer re-created that target leaves two relationships with one target; later writer patches of that page are cancelled whole
  - Trigger: The writer deletes Alice's relationship to Bob (R1), then later re-creates it (R2). The owner presses Revert on the old delete row in Pages history, and revertChange appends R1 beside R2. The next patch naming Bob hits unseenSection, which cancels Alice's whole patch group.
  - Refuter ran: Probe: Revert route and writer task. Actor: Person reverting a writer deletion after recreation.
  - Evidence: `pages.ts:1443`; duplicate target, then page refusal
- **`SM2-D2-1`** · P2 · confirmed, narrower (Astra) · refuter `W3-astra-4` · `server/src/prompt/memory/structured/pages.ts:1478` · client/server
  - Reverting an older writer change of a legacy relationships section on a character page already converted to structured relationships restores the section beside them; the chat file then fails restore whole
  - Trigger: Older chat: character page has a legacy relationships section with writer history; a relationship patch/add/merge converts it (no history entry); person presses Revert on an old legacy row; page holds both; exported chat file's restore answers 400 and imports no records.
  - Refuter ran: Probe: edit, Revert, export and restore routes. Actor: Person reverting legacy history.
  - Evidence: `pages.ts:1478`; same-build restore answered 400
  - Narrower: Confirmed: Revert on an old legacy relationships row puts the prose section back beside the structured relationships, and restoring that exported chat into a fresh chat answers 400 with no records written. The original chat keeps its records and the importer reports the failure; chat-history capture and Markdown-import effects were not exercised.
  - Ran: Route probe restored legacy pages, added a relationship via edits, reverted the old row, exported the package and restored it into an empty chat: 400, zero pages and events.
  - Preconditions: A user with an old or imported chat whose character page has legacy relationships writer history adds a relationship (converting the page), presses Revert on an old legacy row, then restores the exported chat file elsewhere.
- **`SM2-D2-2`** · P2 · confirmed (Astra) · refuter `W3-astra-4` · `server/src/prompt/memory/structured/pages.ts:1857` · client/server
  - A page merge that joins a person-locked relationship with a differing unlocked one keeps the locked text but drops the lock, so the writer can overwrite it
  - Trigger: Person locks Robert's relationship to Alice; Bob's relationship to Alice differs and is unlocked. Merge Robert into Bob: joinedRelationship keeps Robert's text with locked=false (joinedEntry keeps it). The next writer patch of Bob to Alice is admitted and overwrites it.
  - Refuter ran: Probe: lock, merge and writer task. Actor: Person merging duplicate pages.
  - Evidence: `pages.ts:1857`; both locks lost and text replaced
- **`SM2-DG-1`** · P2 · confirmed, narrower (Astra) · refuter `W3-astra-5` · `server/src/prompt/memory/structured/patches.ts:324` · client/server
  - showTargets scans every batch event's text at stored length once per entry comparison and per relationship, so restored pending events with long text block the server event loop for minutes to hours on the next flushing writer window
  - Trigger: Import a chat file whose memory holds a page P (64+ entries) and two active events with empty sources, pendingPatch naming P, and 4M-char summaries; chat on: the next writer window that names any page flushes, and showTargets renormalizes \~8 MB per entry comparison.
  - Refuter ran: probe: bounded scan counts; long-duration claim unmeasured. Actor: Imported content supplier, then owner's writer flush.
  - Evidence: `server/src/prompt/memory/structured/patches.ts:375`; 68/184 summary scans at 8/16 entries
  - Narrower: Confirmed: while sorting targets, showTargets re-normalizes each pending event's full stored summary on every entry comparison (68 and 184 passes at 8 and 16 entries), with no length clamp. The minutes-to-hours stall was not measured or tested with large imports; route and row byte caps bound input size, and relationship and transcript scans are traced only.
  - Ran: Probe imported short pending events through the restore route and ran a real writer window, counting full-summary normalizations (68 at 8 entries, 184 at 16); no long text or timing.
  - Preconditions: A user imports a version-2 JSON chat file from another source holding pending events with very long summaries and a page they name, then chats until a writer window flushes; normal short records finish quickly.
- **`SM2-DG-2`** · P2 · confirmed, narrower (Astra) · refuter `W3-astra-5` · `server/src/prompt/memory/structured/pages.ts:2048` · client/server
  - A page merge matches each source entry, relationship, and note section against the merged list one by one and checks the caps only afterwards, so merging two oversized restored pages blocks the event loop, then refuses
  - Trigger: Import a chat file with two character pages of 20,000 entries each, then merge one into the other in the Pages tab: mergedPages matches each source entry by findIndex/some building keys (\~1e9 key builds) before the 64-entry cap refuses.
  - Refuter ran: probe: bounded route counts; long-duration claim unmeasured. Actor: Imported content supplier, then owner merging pages.
  - Evidence: `server/src/prompt/memory/structured/pages.ts:2048`; 3,234 key normalizations before a 66-entry result is refused
  - Narrower: Confirmed: the merge does quadratic key matching (3N²−N label normalizations) before the 64-entry cap refuses, e.g. 3,234 for two 33-entry pages, and nothing is saved. The event-loop block from two 20,000-entry restored pages was not run or measured; relationship and note-section matching is traced only, and small merges are fast.
  - Ran: Probe restored short pages through the restore route and merged via page-tools, counting 752, 3,040 and 3,234 key normalizations at 16, 32 and 33 entries; the last got 400.
  - Preconditions: A user imports a chat file whose pages hold very many entries (restore checks no count), then explicitly merges two such pages in the Pages tab; import alone does not trigger it.
- **`SM2-DG-3`** · P2 · confirmed, narrower (Astra) · refuter `W3-astra-6` · `server/src/prompt/memory/structured/rebuild.ts:573` · client/server
  - A rebuild's swap matches each staged entry and relationship against every marked live one by linear find building two keys per step, so rebuilding a restored page with many marked entries blocks the event loop at the swap
  - Trigger: Import a chat file with a character page of 20,000 locked entries and start a rebuild: the seed keeps them all, and at the swap withMarkedSections finds each staged entry among the marked ones by linear search building two keys per step (\~M² calls).
  - Refuter ran: probe. Actor: User importing a chat and rebuilding.
  - Evidence: Public rebuild service: 24 / 48 marked entries require 552 / 2,256 swap key calls
  - Narrower: Confirmed: the rebuild swap matches marked entries pairwise, M(M-1) key calls, and restore imposes no entry cap, so imported pages with many locked entries can reach it. Not shown: any event-loop stall, its duration, or instance-wide disruption; only 24 and 48 entries were run, and it occurs only when a rebuild reaches its final swap.
  - Ran: Probe restored 48 locked entries through the real route and ran the public rebuild service at 24 and 48: 552 and 2,256 swap key calls; no 20,000-entry run or timing.
  - Preconditions: A user imports a chat file whose structured-memory page holds many locked entries (beyond ordinary writer-sized pages) and starts a rebuild that reaches its swap; routine pages are small.
- **`SM2-DG-4`** · P2 · confirmed, narrower (Sol) · refuter `W3-sol-5` · `server/src/prompt/memory/structured/prompts.ts:646` · server
  - The patch call lists the chat's 40 oldest stored threads, ended ones included, so once a chat has more than 40 threads the writer can never link an entry to a newer thread
  - Trigger: In a long chat whose writer has opened over 40 threads, a turn advances a thread stored after the 40th; the patch prompt lists only threads 1-40 (oldest, many ended), so the writer cannot set targetThreadId to it, or links an old listed thread.
  - Refuter ran: probe. Actor: Structured Memory user with a long chat.
  - Evidence: The patch omits the 41st thread. Admission accepts its ID if supplied. `server/src/prompt/memory/structured/prompts.ts:646`, `server/src/prompt/memory/structured/patches.ts:826`
  - Narrower: Confirmed: the patch prompt lists the chat's first 40 stored threads, ended ones included, so a newer thread is absent and a new entry following the listing is saved without its link. "Can never link" is too strong: admission accepts any fresh stored thread ID if supplied, existing links can survive, and real models' link choices were not measured.
  - Ran: Probe ran seven Record-now commands on the real route, writer and SQLite store with a loopback model: the patch listed 40 ended threads and the saved goal lacked a link.
  - Preconditions: A Structured Memory user whose chat has accumulated over 40 threads keeps writing, and a window with a shown patch target advances a newer thread; long chats only, then recurring on each such patch.

## SM4 (structured-memory, structured-memory/panel, structured-memory/threads)

2 kept: 2 P2.

- **`SM4-D1-1`** · P2 · confirmed (Astra) · refuter `W3-astra-6` · `src/lib/ChatScreens/MemoryThreadReminder.svelte:50` · client/server
  - In a detached older window (hasNewer) the quiet-thread chip takes the last held message as reminder.from, so Still going overwrites a newer stored anchor and the reminder returns on the next reply
  - Trigger: Long chat, thread T has reminder.from=M_recent. Jump to an old message (search/bookmark/Timeline jump) so the held slice has hasNewer; the old report lists T; open the chip, press Still going: edit stores from=\<last held old message>; quietThreads makes T due again.
  - Refuter ran: probe. Actor: User answering a reminder while viewing older messages.
  - Evidence: Mounted chip emits older anchor; real edit route persists it; quiet count changes from absent to 10
- **`SM4-DG-1`** · P2 · confirmed, narrower (Astra) · refuter `W3-astra-6` · `shared/structuredMemory.ts:3103` · client/server/shared
  - An imported memory preset keeps screening lists of any count and length. Every send then screens every reply against every entry on the server event loop: needles x replies, 2-3 passes per send
  - Trigger: Import a memory preset file whose structured.screening.refusal holds 10k-50k non-matching strings (MemorySettings import). Then send in a Structured Memory chat with \~1,000 replies. confirmedThrough/confirmedWindows run memoryScreenReason per reply per needle, synchronously
  - Refuter ran: probe. Actor: User importing a memory preset, then sending.
  - Evidence: Real sends: two passes, each 32 / 64 / 128 checks for (needles,replies) = (8,4) / (16,4) / (16,8)
  - Narrower: Confirmed: imported screening lists keep any count and length, and each Structured Memory send screens every eligible reply against every needle in two synchronous passes (needles x replies checks). Not shown: any seconds-or-minutes stall or instance-wide blocking; only short lists were run; the worker's third pass is traced, and Coverage does not screen every row.
  - Ran: UI probe imported 8- and 16-needle presets; server probe sent with them: each planner pass ran 32, 64, 128 checks for (8,4), (16,4), (16,8); no timing measured.
  - Preconditions: A user imports a third-party memory preset with very long screening lists, selects it for a chat with Structured Memory enabled and a usable confirmation ceiling, then sends; ordinary short lists are cheap.

## SM5 (structured-memory, structured-memory/panel, structured-memory/threads)

2 kept: 1 P1, 1 P2.

- **`SM5-D2-1`** · P1 (filed as P2) · confirmed (Sol) · refuter `W3-sol-5` · `src/lib/Others/StructuredMemory/PagesTab.svelte:1052` · client
  - After adding the chat's first fact from a page's Manage view, Pages shows no facts (Read lists Facts as empty) until a refresh; a re-add stores a duplicate
  - Trigger: Chat with no facts; Pages > character page > Manage > Add fact > Save. changePageFact sets contents={...before,revision} (empty facts) before factsRequestKey=""; the facts effect consumes the reset during readContents' await, short-cuts on 0 facts, then skips the real answer (same revision key).
  - Refuter ran: probe. Actor: User who saves a chat’s first fact in Pages Manage.
  - Evidence: First Save leaves both views empty. A second Add persists a duplicate. `src/lib/Others/StructuredMemory/PagesTab.svelte:1052`
  - Preconditions: A Structured Memory chat has an empty fact store, and the user adds its first fact from a character page's Manage view. It happens every time on that one empty-to-non-empty Save. A refresh shows the fact, and a duplicate is stored only if the user adds the fact again because the list looked empty.
- **`SM5-DG-1`** · P2 · confirmed (Sol) · refuter `W3-sol-5` · `src/lib/Others/StructuredMemory/RelationshipsTab.svelte:44` · client
  - A same-chat refresh (reply or memory task end, another device's reply install) unmounts the relationship graph, losing its filters, search and selection, which snaps back to the panel's focus target
  - Trigger: Open Relationships, check a filter, type a search and select a node; a reply or memory task ends (or another device's reply installs the chat), moving refresh: events are nulled, the graph remounts with default filters, empty search, and focusId reselected.
  - Refuter ran: probe. Actor: User viewing Relationships during same-chat activity.
  - Evidence: Refresh remounts the graph and resets controls and selection. Browser scroll was unmeasured. `src/lib/Others/StructuredMemory/RelationshipsTab.svelte:83`

## SRVBACKUP (server-backups)

2 kept: 1 P1, 1 P2.

- **`SRVBACKUP-DG-1`** · P1 (filed as P2) · confirmed (Astra) · refuter `W1-astra-r5` · `server/src/data/restore/stageValidatedSnapshot.ts:62` · server
  - A snapshot or archive copied during an in-place reroll restores that reply empty or half-written; the restore walk drops the chatRerollAttempts journal that reopening the same file would apply
  - Trigger: First in-place reroll of a reply (begin clears it, journals the original). While it streams, the 10-min snapshot tick, a manual snapshot or Save local backup copies the store. Restoring that snapshot or importing that archive gives a blank or partial reply with generationFinal 0.
  - Refuter ran: Probe through snapshot and restore routes. Actor: Owner restoring a mid-reroll backup.
  - Evidence: `W1-astra-r5-backup.probe.test.ts`; blank reply and empty journal after HTTP 200
  - Preconditions: A snapshot (the 10-minute tick or a manual one) or a native archive export is captured while a first in-place reroll is waiting for or receiving its reply, and the owner later restores that snapshot or imports that archive. How often this happens depends on reroll duration, capture timing and whether that copy is ever picked.
  - Note: The original reply and the reroll's variable rollback are lost from the restored chat only: the source snapshot still holds them in its journal. The probe produced the blank case through manual snapshot and restore. The half-written and archive-import variants were traced, not run.
- **`SRVBACKUP-D1-1`** · P2 · confirmed (Astra) · refuter `W1-astra-7` · `server/src/routes/backups.ts:485` · client/server
  - Shutdown during a version-2 archive download ends the stream with a clean EOF, so the tab saves a truncated backup and reports Success
  - Trigger: Owner runs Save local backup (POST /api/backups/export); server gets SIGTERM while the archive streams. beginShutdown aborts restoreSignal, onAbort (on the combined signal) returns the generator, the stream closes cleanly, and streamToFile saves the truncated archive and reports Success.
  - Refuter ran: probe. Actor: Instance operator/process manager.
  - Evidence: Route probe: clean EOF one byte short; client probe: `Success`; import: 400

## SRVRES1 (server-resources)

1 kept: 1 P2.

- **`SRVRES1-D2-1`** · P2 · confirmed (Sol) · `server/src/data/checkpointService.ts:339` · server
  - Checkpoint load restores captured loreOverrides/fmIndex/characterVersionId without reconciling them with the chat's current card, leaving lore overrides orphaned under its effective card (every generation then refused 409 chatLoreOverrideOrphaned)
  - Trigger: Owner overrides lore entry e1 in chat C, saves checkpoint P, merges an updated card lacking e1 (followLatest+prune, or default pinPrevious), then loads P: C gets the e1 override back while running on the new card, so every send is refused 409 chatLoreOverrideOrphaned.
  - Evidence: load returns 200 and restores an orphaned override; send answers 409 until it is removed

## SRVRES2A (server-resources)

2 kept: 2 P2.

- **`SRVRES2A-D3-1`** · P2 · confirmed, narrower (Astra) · refuter `W1-astra-r11` · `server/src/data/resourceStore.ts:662` · server
  - Restore/import walk feeds a snapshot's unchecked characters and credentials into the TTS conversion, whose per-candidate linear search makes staging quadratic and holds the worker, restore queue and import slot uncancellably
  - Trigger: Owner imports a stranger's backup archive (POST /api/backups/import) whose DB has \~300k legacy characters with oaiTTSConfig.apiKey, or one such character plus \~1M occupied character-tts-\<id>-k credential entries: the staging worker spins for minutes to hours, NEVER_ABORTED.
  - Refuter ran: Probe: 2 passed; production worker and shutdown: trace only. Actor: Authenticated user importing a legacy native backup, including a supplied backup.
  - Evidence: `server/src/data/migrations/characterTtsCredentials.ts:44`; `pnpm --silent test:agent server/src/tests/W1-astra-r11.probe.test.ts --no-rerun`
  - Narrower: Confirmed: native import converts legacy per-character TTS keys with a linear search over a growing credential array, so comparisons grow quadratically, and while staging runs the import slot stays taken and the request's abort does not reach the runner. Minutes-to-hours runtimes and the collision variant were not run; ordinary reads stay open, and shutdown waits rather than forcing exit.
  - Ran: Probe imported 4/8/16 legacy characters via the authenticated route: 6/28/120 comparisons, all 200; a paused import left the runner unaborted and a second import got 409; worker and queue traced.
  - Preconditions: The owner, signed in and past two confirmations, imports a native backup (possibly someone else's) holding many legacy characters with per-character TTS API keys from before the migration; long stalls need large counts in old backups.
- **`SRVRES2A-DG-1`** · P2 · confirmed, narrower (Astra) · refuter `W1-astra-r5` · `server/src/data/resourceStore.ts:714` · server
  - Restore/import walk runs PRAGMA integrity_check on a stranger's database before and blind to its schema, so the file's own CHECK and index expressions run per row: hours of uncancellable worker time and up to \~1 GB native memory per row
  - Trigger: Import (POST /api/backups/import) a native archive whose valid snapshot also holds `CREATE TABLE t (x TEXT CHECK (length(printf('%.*c',400000000,x))>0))` with 20,000 rows inserted under ignore_check_constraints; the worker evaluates it 20,000x at :714 while the import slot, restore queue and shutdown wait.
  - Refuter ran: Probe of statement order; availability impact trace only. Actor: Owner importing third-party content.
  - Evidence: `W1-astra-r5-walk.probe.test.ts`; integrity runs before version/schema checks
  - Orchestrator: Orchestrator's measurement for HISTORY-D3-1 applies here too (resourceStore.ts:707 opens the file read-only): integrity_check evaluates a file's index expressions per row, but not its CHECK expressions.
  - Narrower: Confirmed: the import and restore walk runs integrity_check before any version or schema check. The orchestrator's measurement on a sibling read-only validator shows index expressions run per row, but CHECK expressions, the trigger used, do not; the hours, the 1 GB per row, and whether the worker can be stopped were not measured.
  - Ran: Probe recorded statement order on two small files: integrity_check ran before user_version and table checks. The orchestrator measured index-expression cost on the chat-history validator; worker impact is traced.
  - Preconditions: An authenticated owner imports a native backup archive from a third party whose database carries costly index expressions; no unauthenticated path is shown, and how often such files occur is unknown.

## SYNCA (resource-sync)

2 kept: 2 P2.

- **`SYNCA-D1-1`** · P2 · confirmed, narrower (Astra) · refuter `W2-astra-4` · `src/ts/storage/resourceSync.svelte.ts:1818` · client/server
  - A conflict read-back that needs more than the fixed 20 s deadlineRead bound never completes, so the refused batch is re-sent and refused forever and none of its units save
  - Trigger: Large modules record or long chat whose read answer needs >20 s on a slow phone link; a second device edits it; the user edits it plus another setting: the batch 409s, the read-back aborts at 20 s, and each backoff re-sends the same batch, so none of its units ever save.
  - Refuter ran: Bounded fake-clock probe. Actor: Owner using two clients on a slow link.
  - Evidence: `resourceSyncDeadlineAudit.probe.test.ts`: repeated 409/20 s aborts; 19 s control saves
  - Narrower: Confirmed with a 21 s response stand-in: every 409 read-back aborts at 20 s, the stale batch is resent, and neither the conflicting nor an unrelated packed edit saves; 19 s recovers. It lasts only while the slow read and missed feed persist; a reload may read fresh state; no real device was measured over 20 s.
  - Ran: A fake-clock probe on the real store simulated 750 s of a settings-record conflict: repeated 409s and 20 s aborts, flush failed, 19 s control saved; chat variant untested.
  - Preconditions: The owner edits a record on one client while another client's feed misses it, then edits it plus another setting there, and the conflict read-back consistently needs over 20 s (large record, slow link); no prevalence was measured.
- **`SYNCA-DG-1`** · P2 · confirmed (Sol) · refuter `W2-sol-s-2` · `src/ts/bootstrap.ts:94` · client
  - Both 120 s boot-read deadlines run while the sign-in password prompt waits for the user, so answering after about 240 s fails the boot with 'The boot read timed out' and leaves the loading screen until reload
  - Trigger: New device or private window: the boot route read's 120 s deadline (bootstrap.ts:94) and then the fallback plain read's (:98) run while authFetch waits on the password prompt (serverAuth.ts:208,156). Answer after \~240 s: boot error, loading screen until reload.
  - Refuter ran: Probe with fake timers and local responses, 2 cases passed. Actor: User signing in with an unregistered browser key.
  - Evidence: `src/ts/bootstrap.ts:94,98`. Login at 150 s loads via fallback. Login at 300 s succeeds and boot stays on the loading screen.

## TRANSCRIPT (chat-transcript)

6 kept: 6 P2.

- **`TRANSCRIPT-D1-1`** · P2 · confirmed (Sol) · `src/lib/ChatScreens/Chat.svelte:2332` · client
  - Rich copy waits forever on a message image that fetches but fails to decode, and the full-screen wait status cannot be dismissed
  - Trigger: With useChatCopy on, click Copy on a message whose body has \<img src="data:image/png;base64,AAAA"> (or src="/"). fetchFileSrc returns ok, the Image fires error, and only onload resolves the await. The copy never runs and the alertWait overlay stays up.
  - Evidence: copy waits for load after the image fired error; overlay cannot be dismissed
- **`TRANSCRIPT-D3-1`** · P2 · confirmed (Sol) · `src/lib/ChatScreens/Chat.svelte:2075` · client
  - Branched-from link sets a fold without checking the source opened or its branch point is held: a windowed source opens unfolded (and refolds later while paging), a trashed source folds the open branch itself
  - Trigger: Branch chat A (>30 msgs) from an older message; reload; open branch B; click 'Branched from A': A opens at its newest row, no fold (target outside the 30-row window). Or trash A first: selectChat refuses, foldChatToMessage folds B at the shared message id.
  - Evidence: folds late for an evicted source; folds the current branch for a trashed or deleted source
- **`TRANSCRIPT-D3-2`** · P2 · confirmed (Sol) · `src/lib/ChatScreens/Chat.svelte:2316` · client
  - Rich copy awaits each message image's fetchFileSrc with no timeout or abort; a host that never answers keeps the undismissable wait overlay up and the copy never happens (sibling of TRANSCRIPT-D1-1)
  - Trigger: Enable chat copy; a message (card greeting, display script, model reply) holds \<img src="https://host/a.png"> whose host accepts and never responds; click Copy: alertWait overlay stays, clipboard never written.
  - Evidence: overlay stays while a read is pending, no deadline
- **`TRANSCRIPT-DG-1`** · P2 · confirmed, narrower (Astra) · refuter `W1-astra-7` · `src/lib/ChatScreens/Chat.svelte:2986` · client/shared
  - Custom GUI rows turn non-name CBS values (card defaultVariables, trigger-set chat variables, message macros) into live markup, so imported text can inject an unscoped page-wide \<style> that bypasses scopeCss and the CSS import-host trust
  - Trigger: Theme Custom HTML with a template showing {{getvar::status}} inside a div; import a card whose defaultVariables is status=\<style>@import url(https://x.example/a.css);body{opacity:.2}\</style>; open its chat: the row renders a live, unscoped page-wide stylesheet.
  - Refuter ran: benign probe; CSS impact trace only. Actor: Card author; owner using a variable in Custom HTML.
  - Evidence: `Chat.svelte:1622,2986`; harmless variable remains unescaped at HTML-parser boundary
  - Narrower: Confirmed for card defaultVariables: a variable read in a Custom HTML template reaches the HTML parser unescaped (names are escaped), and the GUI style sink has no scoping or import check. Excluded or unmeasured: trigger-set values, message, description and lore macros, an injected stylesheet's real page-wide effect, and a remote CSS load on each open.
  - Ran: A mounted Chat probe with "A & B" saw the name escaped, the variable raw at DOMParser and a style comment unscoped; injected markup and CSS effects are trace only.
  - Preconditions: The owner uses a Custom HTML theme template that shows a chat variable with safe mode off, and imports a third-party card whose default variable holds markup; supported and realistic, though less universal than the earlier name path.
- **`TRANSCRIPT-DG-4`** · P2 · confirmed (Astra) · refuter `W1-astra-7` · `src/lib/ChatScreens/Chat.svelte:2744` · client/server
  - A branch taken before the SupaMemory cursor copies supaMemoryData whose cursor message is absent from the branch; once the branch outgrows the context every send fails with 'SupaMemory: chat ID not found'
  - Trigger: With legacy SupaMemory on and a summarized chat (supaMemoryData cursor = message K), press Branch on a message before K, keep chatting until the branch history exceeds the context, send: server supaMemory returns 'chat ID not found' on every send.
  - Refuter ran: probe. Actor: Owner branching a legacy SupaMemory chat.
  - Evidence: Actual Branch output → create route → two sends fail at assembly with the copied absent cursor
- **`TRANSCRIPT-DG-5`** · P2 · confirmed, narrower (Sol) · refuter `W1-sol-8` · `src/lib/ChatScreens/Chat.svelte:2489` · client
  - Rich copy calls clipboard.write only after network fetches, FileReader and image load tasks, outside the click's user gesture; on Safari the write and both writeText fallbacks reject, nothing is copied, and NotAllowedError alerts appear
  - Trigger: Enable chat copy, open the instance in Safari (iOS/macOS) over HTTPS, press Copy on a message of a character with a stored portrait: clipboard.write runs after fetch/FileReader/img-load tasks and rejects NotAllowedError; both writeText fallbacks reject too.
  - Refuter ran: Modeled gesture probe passed. Native Safari trace only. Actor: Safari user copying a character message on a public HTTPS instance.
  - Evidence: `Chat.clipboardGesture.probe.test.ts:229` shows no copy and two rejected fallbacks. `src/ts/alertQueue.ts:185` folds matching errors into one dialog.
  - Narrower: Confirmed under a modeled gesture rule: Copy on a message of a character with a stored portrait reaches clipboard.write only after fetch, FileReader and image-load tasks, then the rich write and both writeText fallbacks reject and the old clipboard stays. Native Safari behavior was not run; the two rejections fold into one dialog; the Firefox claim was not established.
  - Ran: A mounted real Chat row with a modeled gesture deadline saw no write before the deadline, then one rich and two plain writes failed with NotAllowedError; Safari was not launched.
  - Preconditions: A Safari user on an HTTPS instance with chat copy enabled presses Copy on a message of a character that has a stored portrait; ordinary for such users and repeated on each click, with the previous clipboard left intact.

## TRANSL (translation)

9 kept: 9 P2.

- **`TRANSL-D1-1`** · P2 · confirmed (Sol) · refuter `W4-sol-5` · `src/ts/translator/translator.ts:789` · client
  - Translated HTML export of a non-selected chat uses the selected chat's translator preset, translator note and request ids instead of the exported chat's
  - Trigger: LLM translator; chat B of the selected character has its own translator preset (or another pinned card/binding) while chat A is selected; export B from the side chat list as HTML with Translate content: B is translated with A's preset, note and request ids.
  - Refuter ran: probe. Actor: User exporting another chat as translated HTML.
  - Evidence: `src/ts/characters.ts:320–326`, `src/ts/translator/translator.ts:789`
- **`TRANSL-D1-2`** · P2 · confirmed (Sol) · refuter `W4-sol-5` · `src/ts/translator/translator.ts:648` · client
  - Google (non-experimental) reverse translation sends sl=translatorInputLanguage, so with an explicit Source Language the composer input translation returns the typed text untranslated
  - Trigger: Google translator, translator ko, Source Language English (not auto), experimental off; enable composer input translation and type Korean in the translation box: request is sl=en&tl=en, the main box gets the Korean text untranslated.
  - Refuter ran: probe. Actor: User typing in the Google translation composer with an explicit source language.
  - Evidence: `src/ts/translator/translator.ts:648` sends `sl=en&tl=en` for Korean input
- **`TRANSL-D2-1`** · P2 · confirmed, narrower (Astra) · refuter `W4-astra-5` · `src/ts/translator/translator.ts:965` · client/server
  - Translated HTML export with Combine Translation and a non-LLM translator re-runs editdisplay with placeholder source id "simple"; the server fails every target, the tab toasts a render failure per message, and no display script runs
  - Trigger: Translator ko, type Google, Combine Translation on. Side chat list > Export > HTML File > Translate content. exportChat calls translateHTML(v,false,"",-1,false,transform); each \<p> goes to serverProcessScript with sourceId "simple"; server: character no longer exists; toast per message.
  - Refuter ran: Paired client and HTTP-route probes. Actor: User exporting a translated chat.
  - Evidence: Both `translationExport.probe.test.ts` files pass; `translator.ts:965`, `prompt/transform.ts:764-766`
  - Narrower: Confirmed: in a translated HTML export with Combine Translation and a non-LLM translator, the combined paragraph's server editdisplay rerun targets source id "simple", fails, and toasts. Translated HTML is still returned, client edittrans still runs and no saved data changes; exports without a saved revision skip that stage. Toast count over many messages was traced, not run.
  - Ran: Paired probes: the real server route failed a target naming "simple" while a valid owner succeeded; the client export path sent that target, showed one toast and returned translated HTML.
  - Preconditions: An ordinary user with a non-LLM translator (such as Google) and Combine Translation on exports a chat as HTML with translated content; one qualifying paragraph is enough and no adversary is needed.
- **`TRANSL-D3-1`** · P2 · confirmed (Astra, then an orchestrator probe) · refuter `W4-astra-5` · `shared/translation/pipeline.ts:196` · client/server/shared
  - stripTranslatorReasoning's tag pattern \[^>\]\* scans to the end from every unclosed \<think/\<Thoughts opener: quadratic in message length, run synchronously in runner.translate() with Exclude Chain-of-Thought, stalling the server event loop
  - Trigger: Exclude CoT on the LLM preset (target message); import a stranger's chat whose message data is "\<think".repeat(100000); toggle translation on it (or any later message with a history-slot preset): runner.ts:332 strips it in work's sync prefix, server blocked for tens of seconds
  - Refuter ran: Trace only for availability; tiny route probe passed. Actor: User translating imported chat content.
  - Evidence: `pipeline.ts:196-209`; bounded probe proves synchronous reachability, not growth or a stall
  - Orchestrator: Astra showed with one short message that the scan runs synchronously before runner.translate returns, and ran no growth case. The orchestrator's probe (refute/scratch/W4-orch) measured stripTranslatorReasoning at 13.8/53.9/212.1 ms for 2,000/4,000/8,000 unclosed '\<think' openers and 20.0/79.3/319.2 ms for '\<Thoughts' (four times per doubling; the same number of closed pairs takes 0.4/0.7/2.6 ms). The candidate's 100,000 openers (about 33 s by that growth) are extrapolated, not run.
- **`TRANSL-D3-2`** · P2 · confirmed (Astra, then an orchestrator probe) · refuter `W4-astra-5` · `shared/translation/pipeline.ts:50` · client/server/shared
  - SLOT_PATTERN's slot::out::(\[^}\]+) / slot::history::(\[^}\]\*) alternatives scan to the end from every unclosed opener: quadratic in prompt length, run synchronously in runner.translate() (translatorHistorySlotCounts) and per step
  - Trigger: Import a stranger's .risutl whose step prompt ends with "{{slot::out::".repeat(50000); import auto-selects it; the next stored translation or send hand-off scans it at runner.ts:338 and per step request, blocking the server event loop for seconds each time
  - Refuter ran: Trace only for availability; tiny import/route probes passed. Actor: User importing and using a translator preset.
  - Evidence: `pipeline.ts:50,161`; accepted prompt reaches scanner, but growth/stall unmeasured
  - Orchestrator: Astra showed that an imported preset's prompt reaches the scanner synchronously, and ran no growth case. The orchestrator's probe (refute/scratch/W4-orch) measured translatorHistorySlotCounts at 39.5/154.5/567.6 ms and fillTranslatorSlots at 34.9/139.3/557.6 ms for a prompt with 2,000/4,000/8,000 unclosed '{{slot::out::' openers, and 41.7/165.8/664.6 ms for '{{slot::history::' (four times per doubling; closed slots take 0.3/0.4/1.2 ms). The candidate's 50,000 openers (about 22 s per scan by that growth) are extrapolated, not run.
- **`TRANSL-DG-1`** · P2 · confirmed (Sol) · refuter `W4-sol-5` · `src/lib/Playground/PlaygroundTranslation.svelte:143` · client
  - Playground translation calls runTranslator(text, false, sourceLang, outputLang); for reverse=false the third argument is the destination, so it translates into the Source Language (English stays English)
  - Trigger: Translator type Google; Playground > Translation; Source Language English (default), Translator Language Korean; type 'Hello' and click Translate: Google is asked tl=en and the output is the English text (same for Bulk at :112, DeepL, LLM).
  - Refuter ran: probe. Actor: User translating between different languages in Playground.
  - Evidence: `src/lib/Playground/PlaygroundTranslation.svelte:112` and `:143`
- **`TRANSL-DG-2`** · P2 · confirmed (Sol) · refuter `W4-sol-5` · `src/ts/process/tts.ts:700` · client
  - Hugging Face TTS with a non-English hfTTS.language translates the spoken text into English (runTranslator(text, false, "en", language)), so the model for that language receives English
  - Trigger: Character TTS mode Hugging Face, Language 'ja', any translator; speak an English reply: the translator is asked tl=en (DeepL X target_lang EN, source_lang JA) and the HF body inputs is the English text.
  - Refuter ran: probe. Actor: User playing a reply through a non-English Hugging Face voice.
  - Evidence: `src/ts/process/tts.ts:700–709` sends the English-target result to the voice
- **`TRANSL-DG-3`** · P2 · confirmed (Sol) · refuter `W4-sol-5` · `src/ts/translator/bilingualInterleave.ts:43` · client
  - Bilingual display pairs every line alone except code fences: a Markdown table renders as literal pipe text, a multi-line \<details> is emptied and pruned with its body shown expanded, an unclosed fence shows the wrapper tags as code
  - Trigger: LLM translator (message target), chat Bilingual display on; a reply with a Markdown table or a multi-line \<details>/\<summary> block gets a stored translation: rows render as '\| Name \| HP \|' paragraphs; the disclosure widget is gone, content expanded.
  - Refuter ran: probe. Actor: Reader viewing a stored translation in bilingual mode.
  - Evidence: `src/ts/translator/bilingualInterleave.ts:43–54` breaks tables, disclosures and unclosed fences in the mounted row
- **`TRANSL-DG-5`** · P2 · confirmed, narrower (Astra) · refuter `W4-astra-5` · `src/ts/translator/storedTranslation.svelte.ts:242` · client/server
  - Stored-translation POSTs are held open for the whole run with no per-tab cap; six of them take every HTTP/1.1 connection of the browser to the instance, stalling saves, /api/transform renders and chat reads until a run answers
  - Trigger: Direct HTTP/1.1 self-host (plain http or the server's https); LLM translator, message target; click the translation toggle on six old rows within seconds: further saves and row renders from every tab wait until a translation finishes (up to 10 min).
  - Refuter ran: Client/route probes; browser impact trace only. Actor: User requesting several stored translations.
  - Evidence: 7 concurrent local transport calls; route waits for provider; browser pool not measured
  - Narrower: Confirmed: one tab sends stored-translation POSTs with no application cap, each held open until the provider answers. That six of them use up a browser's HTTP/1.1 pool and stall saves, renders and chat reads across tabs was not measured; saves have deadlines and can fail at them instead; behind a multiplexed connection the six-connection argument does not hold.
  - Ran: Client probe saw seven distinct translation requests pending from one tab; route probe saw the answer held until the provider replied; no browser connection pool was run.
  - Preconditions: An authenticated user on a direct HTTP/1.1 self-host with an LLM translator toggles translation on several old messages within seconds while providers are slow; pool size and wait length are unverified.

## UI1 (ui-theming)

3 kept: 3 P2.

- **`UI1-D1-1`** · P2 · confirmed, narrower (Astra) · refuter `W4-astra-6` · `src/lib/ChatScreens/Suggestion.svelte:308` · client/server
  - Automatic suggestion answer is discarded when a detached post-done server write (stored translation, HypaV3/Structured Memory) moves the chat revision during the request, and nothing requests again
  - Trigger: Auto Suggestions on plus LLM stored translation with chat auto-translate (or HypaV3 memory due). Send; the server's detached translation/memory write lands while the submodel request runs; sameTranscript() fails on revision; strip stays empty, no re-request.
  - Refuter ran: probe. Actor: Auto Suggestions user with automatic stored translation.
  - Evidence: `Suggestion.svelte:308–310,368`; `Suggestion.W4-astra-6.probe.test.ts`
  - Narrower: Confirmed for automatic stored translation: its detached commit advances the chat revision during the suggestion request, the answer is discarded and nothing requests again; manual reroll recovers. The HypaV3 memory path is trace only and Structured Memory was not exercised. With a translator configured the empty strip shows the translation toggle as well as reroll.
  - Ran: Probe mounted the real Suggestion component and delivered a stored translation refresh while a stand-in answer waited: list stayed empty, one request, no retry; the control showed suggestions.
  - Preconditions: A user has Auto Suggestions on with LLM stored translation, a target language and chat auto-translate, and the translation commits while the suggestion request runs; ordinary settings, frequency depends on unmeasured relative latency.
- **`UI1-D3-1`** · P2 · confirmed (Sol) · refuter `W4-sol-6` · `src/lib/ChatScreens/Suggestion.svelte:215` · client
  - A suggestion request cancelled by a chat switch is dropped, not queued: back in that still-loaded chat there are no suggestions and no new request until the next send or a manual reroll
  - Trigger: Auto Suggestions on. Send in chat A and let the reply finish. While the suggestion request runs, select chat B, then select A again (A is still held). updateSuggestions cancels A's request without adding to pendingChatKeys, so A's strip shows only the reroll button and nothing requests again.
  - Refuter ran: Probe. Actor: Auto Suggestions user who switches chats during a request.
  - Evidence: One request, one abort, and a lone reroll button after return. `src/lib/ChatScreens/Suggestion.svelte:215,581`
- **`UI1-DG-3`** · P2 · confirmed, narrower (Astra) · refuter `W4-astra-6` · `src/lib/ChatScreens/BackgroundDom.svelte:24` · client/server
  - A background with any {{...}} goes blank and is rebuilt (video/audio/CSS animations restart) at each message append or delete, and every \~3 s while a reply streams in a long chat
  - Trigger: Card backgroundHTML with {{char}} or {{video::x}}; send a message. The append (and, in a windowed chat, each job checkpoint patch via installChatPatch's noteWindow) re-runs the await expression; the then branch is destroyed until /api/transform answers, then rebuilt.
  - Refuter ran: probe. Actor: User with a CBS background.
  - Evidence: `BackgroundDom.svelte:24`; `chatStore.svelte.ts:3863`; `BackgroundDom.W4-astra-6.probe.test.ts`
  - Narrower: Confirmed in happy-dom: a background containing {{...}} is removed while its transform awaits and reinserted as a new node after each accepted append or delete, and after each accepted text-only streamed checkpoint in a windowed chat. Media and animation restarts and the blank duration were not measured; checkpoints come only when new text exists and 3 s have passed.
  - Ran: Probe mounted the real component with a deferred transform stand-in: a {{char}} background was replaced twice for append/delete and twice for two windowed checkpoints; a literal background stayed.
  - Preconditions: A character's backgroundHTML contains any {{...}} (typed in the editor or from an imported card) and the user sends or deletes a message, or streams a reply in a windowed long chat; ordinary use.

## UI2 (ui-theming)

4 kept: 4 P1.

- **`UI2-D1-1`** · P1 (filed as P2) · confirmed (Sol) · refuter `W4-sol-6` · `src/lib/UI/GUI/MultiLangInput.svelte:37` · client
  - After a character switch with the Advanced tab open, a card's plain creator notes are hidden in the editor and the next edit or language click deletes them
  - Trigger: Import a card with plain creator_notes (B). Open another character's Character > Advanced tab and click B in the rail. B's Creator Notes box shows empty with no language button. Typing there, or adding English and clicking it, saves "\\n# \`en\`\\n\<typed>" and B's notes are lost.
  - Refuter ran: Probe. Actor: Card editor switching characters with Advanced open.
  - Evidence: Same textarea goes blank, then an edit replaces the imported notes. `src/lib/UI/GUI/MultiLangInput.svelte:27,37`
  - Preconditions: The editor has Character > Advanced open on one non-private character and switches through the rail to another non-private character whose creator notes are still plain text (for example a freshly imported card not yet opened in Advanced, since a fresh mount there wraps plain notes in an English section). The notes are lost only when the user then types into the box that looks empty, or adds English and clicks it. The switch alone leaves the record intact.
- **`UI2-D1-2`** · P1 (filed as P2) · confirmed (Sol) · refuter `W4-sol-6` · `src/lib/UI/GUI/MultiLangInput.svelte:35` · client
  - Opening the Advanced tab rewrites the character's creator notes with no user edit (empty notes show an empty Creator Notes box in chat; free text beside an en section is dropped)
  - Trigger: Create a character (creatorNotes "") and open Character > Advanced. On mount MultiLangInput writes creatorNotes = "\\n# \`en\`\\n " and the chat then shows an empty Creator Notes box. Notes "Intro\\n# \`en\`\\nX" lose "Intro" on mount. Plain notes get the tag in exports.
  - Refuter ran: Probe. Actor: Card editor opening Advanced.
  - Evidence: Tab open queues a write, removes a mixed card’s preamble, and creates a blank quote from empty notes. `src/lib/UI/GUI/MultiLangInput.svelte:35`
  - Preconditions: Any card editor opening Character > Advanced triggers the write. Text is lost only for notes with free text before an `en` language section (imported cards). Empty notes, which every new card has, only gain a blank English section that shows an empty Creator Notes quote in chat, and plain notes gain an English heading.
  - Note: Text is lost only when the notes have free text before an `en` section, typically on an imported card: that preamble is dropped as soon as Advanced opens. For empty notes (every new card) and plain notes, the unrequested write only adds an English section heading, which the refuter rated P2.
- **`UI2-D2-1`** · P1 (filed as P2) · confirmed, narrower (Sol) · refuter `W4-sol-6` · `src/lib/UI/GUI/MultiLangInput.svelte:22` · client
  - Emptying a creator-notes language that has another section after it saves an empty section, which the parser reads as swallowing the next language (it vanishes from editor and chat; a second clear deletes its text)
  - Trigger: Advanced tab, Creator Notes with en, ko, ja sections (en/ko/ja added in that order). Select 한국어, delete all text, click out. Saved "\\n# \`en\`\\nEN\\n# \`ko\`\\n\\n# \`ja\`\\nJA": parse gives ko="\\n# \`ja\`\\nJA", no ja. The 日本語 button disappears and chat loses ja. Clearing ko again deletes JA.
  - Refuter ran: Probe. Actor: Card editor clearing a non-final translation.
  - Evidence: The next translation disappears and a second clear deletes it. The quote offers Japanese. The UI language picker omits it. `src/ts/util.ts:385`, `src/ts/setting/languageSettingsData.svelte.ts:38`
  - Narrower: The first clear hides the next language in the editor and in the chat quote, but its text is kept inside the cleared section. It is deleted only when that section is cleared again. No reader's UI language can be Japanese (the picker has none), so in chat only the quote's Japanese button is lost.
  - Preconditions: A card editor whose creator notes have another language section after the one being edited (the probe used en, ko, ja added in that order) deletes all of that section's text. The next language is hidden at once, but its text is deleted only if the editor clears the same section a second time.
- **`UI2-D2-2`** · P1 (filed as P2) · confirmed (Sol) · refuter `W4-sol-6` · `src/lib/UI/GUI/MultiLangInput.svelte:69` · client
  - The "+" language list offers languages the notes already have; picking one empties that section, and the next language-button click saves the deletion
  - Trigger: Advanced tab, notes with en "EN" and ko "KO". Click "+", pick English (existing languages are listed): the box empties via valueObject.en = "". Click the top-row English button: updateValue turns en "" into " " and saves. The English notes are deleted. The same happens with 한국어 then English, which deletes ko.
  - Refuter ran: Probe. Actor: Card editor choosing an existing language under “+”.
  - Evidence: The add list clears the section and a top-row click queues the deletion. `src/lib/UI/GUI/MultiLangInput.svelte:49,69`
  - Preconditions: A card editor clicks '+' and picks a language the notes already hold (English is always listed), then clicks a top-row language button or types in the box. The probe needed nothing more than an ordinary card with English and Korean notes. Picking alone and leaving does not change the record.

## Not kept

Filed by a finder and then refuted, found already recorded, or left undecided.

- **`MCP-DG-1`** · P2 as filed · could not decide (Astra wrote refuted; changed by the orchestrator by reading) · refuter `W1-astra-5` · `src/ts/process/mcp/filesystemclient.ts:543` · client/server
  - internal:fs deletes, overwrites, moves and copies files in the picked folder on the model's call with no consent, unlike RisuAccess writes; imported content can steer it
  - Trigger: Enable an internal:fs module globally and pick a folder; import a stranger's card whose text says to call fs_list_directory then fs_delete_file on every file; chat: the server job offers the fs tools, the model calls fs_delete_file, the tab removes each file with no prompt.
  - Refuter ran: Trace only for full trigger; conditional probe. Actor: Owner enabling filesystem MCP; imported content author.
  - Evidence: `filesystemclient.ts:38`; probe assumes edit permission instead of producing it
  - Orchestrator: Astra wrote 'refuted' because the browser's edit-permission grant for the picked folder was not run (no browser run was part of wave 1). The code part holds: no application confirmation before write/delete/move. Needs a browser check.
- **`MCP-DG-6`** · P2 as filed · could not decide (Astra wrote refuted; changed by the orchestrator by reading) · refuter `W1-astra-5` · `server/src/mcp/jobTools.ts:232` · client/server
  - A tool name listed by two MCP clients with different descriptors is offered twice; Anthropic and Gemini refuse requests whose tools repeat a name, so every request of the chat fails
  - Trigger: Enable two remote MCP modules that both list a tool named search with different descriptions; send with an Anthropic or Gemini model: the request's tools hold two 'search' entries (jobTools.ts:232, dedupe keeps differing ones), the provider answers 400; every send fails.
  - Refuter ran: Probe proves payload only. Actor: Owner enabling overlapping MCP tools.
  - Evidence: `mcpDuplicateOffer.W1-astra-5.probe.test.ts`: 1 passed; provider 400 premise unverified
  - Orchestrator: Astra wrote 'refuted' because the provider's rejection of two tools with one name was not verified (no remote calls). The code part holds: both descriptors are sent to Anthropic and Gemini; the guide records the duplicate offer. Needs one real request.
- **`MEM1-D1-1`** · P2 · already recorded (Astra) · refuter `W1-astra-6` · `server/src/prompt/memory/hypav3.ts:1830` · client/server
  - With a local (WebLLM) summarization model and Similarity Correction on, every HypaV3 send with stored summaries fails at selection, contrary to the UI warning, module comment and guide
  - Trigger: Set HypaV3 model to Qwen3 (GPU), tick Similarity Correction (standard impl), have stored summaries; send: selectStandard calls summarize for the correction query, which throws LOCAL_SUMMARIZATION_UNSUPPORTED, and the send fails every time.
  - Refuter ran: Probe; correction failure reproduced, two exclusions verified. Actor: Owner selecting a browser summary model and Similarity Correction.
  - Evidence: Archived HypaV3 plan U2/D5 and Modes; `hypav3.ts:1830`; probe test 1
- **`MEM1-DG-1`** · P2 · already recorded (Astra) · refuter `W1-astra-6` · `server/src/prompt/assemble.ts:1152` · client/server/shared
  - With a local (WebLLM) summarization model, every send whose trimmed HypaV3 gap is over gapConfirmTokens asks the gap question again; its background promise never happens (task skips localSummarization) and its 'Generate' always fails the send
  - Trigger: Preset summarization model set to a WebLLM model (Qwen3 GPU), task service on, HypaV3 chat whose uncovered history trims over gapConfirmTokens (10,000). Each send asks the gap question; 'Continue' repeats next send (task skips localSummarization); 'Generate' fails the send.
  - Refuter ran: Probe at default 10,000-token threshold; repeated question and failed Generate. Actor: Owner using browser summarization with a long uncovered history.
  - Evidence: Archived HypaV3 plan U2/U4/D4/D10; `memory.md:356`; probe test 5
- **`SCRIPTS1-D1-2`** · P1 (filed as P2) · already recorded (Astra) · refuter `W1-astra-r10` · `server/src/lua/bindings.ts:1752` · server
  - Button and form Lua runs never enter withChatReadView, so setFullChat and indexed setters after a wait plus any refreshing call delete or overwrite another client's intervening chat edits
  - Trigger: Button: getFullChat, alertInput wait (device B appends/edits a message), setState (refreshes scope, flushes), setFullChat(stale copy). Baseline is taken from the refreshed chat, so the replace deletes B's message. commandRunner.ts:183 bypasses the read view.
  - Refuter ran: Probe: 5 passed; behavior remains present. Actor: Same owner using two authenticated clients.
  - Evidence: Prior button case: `docs/reports/audits/codebase/durable-data-loss-2026-11-18.md:41`; indexed case: `docs/reports/audits/codebase/static-audit-2026-12-02.md:79`; current fallback: `server/src/lua/bindings.ts:1752`
