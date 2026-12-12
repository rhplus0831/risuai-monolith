# Whole-source static audit — 2026-12-10

Audited commit: `5edeaf603` (`docs(plan): retire the Browser-Server Transport Traffic Remediation plan`) on `dev`. Finders read the main checkout; refuters worked in ten detached worktrees at that commit. The checkout and the worktrees were checked clean at that commit after every wave. Owner decisions for 34 judgment-call items were recorded on `2026-12-11` (see [Owner decisions (2026-12-11)](#owner-decisions-2026-12-11)), and 12 manual checks were filed in [manual-checks.md](../../../backlog/manual-checks.md). All 9 Security-boundary P1 defects plus the 2 owner-decided MCP security items (`MCP-DG-1`, `MCP-D1-5`) — 11 items total — were fixed on `2026-12-11` in Phase 1 remediation (see [Phase 1 remediation status (2026-12-11)](#phase-1-remediation-status-2026-12-11)). All 19 Data-loss/corruption P1 defects, owner-approved `SCRIPTS1-D1-2`, companion P3 `CBS2-D1-4`, and 3 coupled sibling fixes were fixed on `2026-12-11` in Phase 2 remediation (see [Phase 2 remediation status (2026-12-11)](#phase-2-remediation-status-2026-12-11)). The 11 remaining P1 defects were addressed on `2026-12-12` (see [Phase 3 and selected Phase 4 remediation](#phase-3-and-selected-phase-4-remediation-2026-12-12)). The [next batch](#additional-p2-remediation-2026-12-12) covers 54 further P2 IDs. The [remaining 91 P2 records](#remaining-p2-remediation-2026-12-12) are linked to their fixes below. See the [High and P3 change log](high-p3-remediation-2026-12-12.md) and the [Med, Low and deletion review](performance-cleanup-2026-12-12.md). The [test-only review](test-only-review-2026-12-12.md) includes the independent follow-up.

Scope: the whole product source, 359,071 lines, cut by owning guide into 57 cuts, most of 3,400 to 8,500 lines (after the pilot, a file over 5,000 lines was split by line range across cuts). Each cut was read under two lenses, defects and efficiency with dead code, each in up to three rounds and a gap round. The earlier whole-tree pass is the [2026-12-02 static audit](static-audit-2026-12-02.md), which read six domains; this one reads every file.

Result: 1,208 findings filed, 1,182 kept. Defects: 39 P1, 157 P2, 297 P3. Efficiency: 32 High, 119 Med, 254 Low. Dead code: 137 safe to delete, 121 referenced only by tests, 26 for the owner to decide.

All 201 findings filed as P1 or P2 were traced by a second model (Astra or Sol) in a worktree, and all of them have a probe that ran at least part of the claim, the refuter's or the orchestrator's. The final verdicts hold no "refuted" and 2 "could not decide", but 16 of the final verdicts are the orchestrator's, not the second model's: the refuters' own tables had 4 refuted and 13 undecided (see [Method](#method)).

## The lists

| File                                                         | Holds                                                                                                             |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| [defects-p1-p2.md](static-audit-2026-12-10/defects-p1-p2.md) | The 196 kept P1 and P2 defects with trigger and refuter evidence, and the 3 already recorded and 2 undecided ones |
| [defects-p3.md](static-audit-2026-12-10/defects-p3.md)       | The 297 kept P3 defects                                                                                           |
| [efficiency.md](static-audit-2026-12-10/efficiency.md)       | The 405 kept efficiency findings                                                                                  |
| [dead-code.md](static-audit-2026-12-10/dead-code.md)         | The 284 kept dead-code findings                                                                                   |

Each list is grouped by cut and ends with the findings of its kind that were not kept. The 39 P1 findings are also written out [below](#p1-findings-39).

How to read an entry:

- **ID**: `<cut>-<lens><round>-<n>`. The lens is `D` (defects) or `E` (efficiency and dead code). The round is 1 to 3, or `G` for the round that worked the critic's gaps.
- **Rating**, from the finders' brief. Defects: **P1** is data loss or corruption, a security boundary, or a wrong result on a path a user reaches in ordinary use; **P2** is a correctness, availability or persistence defect on a realistic path; **P3** is a narrower reliability or maintenance defect (a wrong comment or guide sentence, a test that cannot fail, a dead branch that hides an unhandled case). Efficiency: **High** is waste on a path an ordinary user hits many times a session that also grows with chat length, record count or payload size, or costs a whole extra network round trip, model call or full-table read each time; **Med** is the same on a path hit a few times a session, or a constant-size waste on a hot path; **Low** is waste on a rare path, or small and constant. Dead code: **safe-to-delete** has no reference or cannot be reached, **test-only** is referenced only by tests, **owner-decision** is a retired feature's remnant that still has a live reference.
- **Verdict and who gave it**: `confirmed`; `confirmed, narrower` (the defect is there, with a narrower condition or effect than the title says); `already recorded` (in a guide's limitations, an earlier audit or plan, or as a duplicate of another finding of this run: see [Open items](#open-items)); `could not decide`; `refuted`. "Astra, then an orchestrator probe" means the refuter did not run the step that shows the effect and the orchestrator's own probe finished the verdict. "orchestrator" alone is `LLM2-D1-3`.
- **Title and trigger** are the finder's words and were written before the check. Where the verdict is narrower, the title overstates.
- **Evidence** is the checker's reason. In the three Opus-verified lists it may correct the finder's line number or figure (`UI2-E1-1` cites a line past the end of its file; the reason gives the right one), name a reference the finder missed, or say that it does not recommend the change. A rating note on the first line ("not recommended") is the verifier's.
- **P1 and P2 entries carry more lines.** "Refuter ran" and "Actor" are the refuter's own table cells: what its probe covered (a cell that says "trace only" means that part was read, not run) and who has to act. "Orchestrator" is the orchestrator's note where it ran its own probe. "Narrower", "Ran", "Preconditions" and "Note" were written afterwards by a third reader (an Opus agent) from the refuter's report, when this report was checked: they summarize that report and are not a new verdict.

What the triage should know before it files anything:

- **The P1 rating is mostly the refuter's.** 34 of the 39 P1 findings were filed as P2 and raised by the refuter, which applied the brief's definition literally ("a wrong result on a path a user reaches in ordinary use"). The eleven in the third P1 group are wrong results, not losses.
- **A passing probe means the defect is present.** Every refuter probe asserts the defective behavior. The probes are not in the repository (see [Raw material](#raw-material)).
- **Part of a claim can rest on a trace.** 22 kept P1/P2 findings have a refuter cell that mentions a trace and no orchestrator probe: `ASSETS-DG-1`, `BACKUPHUB-DG-1`, `CBS1-D1-1`, `CBS1-D2-1`, `CBS2-D1-1`, `CBS2-D3-3`, `GEN1-D3-1`, `GEN3-D3-1`, `GEN3-D3-2`, `LIVE-D1-1`, `LLM3-D1-1`, `LLM3-DG-1`, `LOREOOC-D2-2`, `LOREOOC-D3-1`, `LOREOOC-DG-2`, `PIPE1-D3-1`, `PIPE2-D1-1`, `PIPE2-D2-1`, `SRVRES2A-D3-1`, `TRANSCRIPT-DG-1`, `TRANSCRIPT-DG-5`, `TRANSL-DG-5`. Usually the first step was run and the consequence (at full size, in a real browser, on the server side) was read.
- **Sizes are extrapolated.** A finding about growth (a scan that grows with the square of its input, memory per entry) was measured at a small bounded input. The figure at the size the trigger names is computed from that growth, not run.
- **P3 defects, efficiency findings and dead code were not run.** A second Opus agent read each against the source. No efficiency finding was measured, and nothing was deleted to prove dead code dead.
- **Kept findings can still overlap.** Verifiers dropped the duplicates they recognized, inside a cut (across the two lenses or across rounds) and across cuts; those are under "Not kept" with the ID that covers them. No systematic merge was done. Titles say "sibling of" where the finder saw it.
- **The check against earlier records was each agent's own.** Finders, verifiers and refuters had to search the backlog files, the guides' hazards and limitations, and the earlier audits. The lists were not compared with the backlog again afterwards.
- **The tail was not reached.** See [Limits](#limits).

## Method

| Stage                                  | Cuts | Lines   | Opus agents | Minutes | Tokens | Filed | P1/P2 candidates |
| -------------------------------------- | ---- | ------- | ----------- | ------- | ------ | ----- | ---------------- |
| Pilot                                  | 6    | 43,912  | 76          | 60      | 0.89 B | 129   | 15               |
| Wave 1 (and the pilot cuts' gap round) | 13   | 82,297  | 219         | 114     | 2.35 B | 318   | 60               |
| Wave 2                                 | 13   | 65,102  | 183         | 103     | 1.95 B | 207   | 24               |
| Wave 3                                 | 13   | 92,598  | 203         | 132     | 2.10 B | 283   | 50               |
| Wave 4                                 | 12   | 75,162  | 186         | 118     | 1.83 B | 271   | 52               |
| Total                                  | 57   | 359,071 | 867         | 527     | 9.12 B | 1,208 | 201              |

Each stage was one Workflow run of Claude Opus agents (the orchestrating session ran Claude Fable 5.2), with this shape per cut:

1. **Finders.** One chain per lens, up to three rounds. A finder reads every file of the cut in full and files findings with the code quoted, a trigger and the call chain; a later round gets what the earlier rounds filed and reads for what they missed. Finders run nothing.
2. **Verifiers.** A second Opus agent reads every finding that is not a P1 or P2 defect against the source and answers confirmed, confirmed narrower, refuted or already recorded. Of 1,007 such findings: 888 confirmed, 98 narrowed, 12 refuted, 9 already recorded.
3. **Critic.** One Opus agent per cut lists what the rounds left: line ranges no finding or note cites, hypotheses not followed, callers outside the cut. 369 gaps over the 57 cuts.
4. **Gap round.** One more finder per lens works the critic's list, where it names that lens (100 of the 114 cut and lens pairs; a gap that names both lenses goes to both): 196 more findings.

The 201 findings filed as P1 or P2 then went to Codex refuters, at most five candidates each: `gpt-6-astra` when the finding crosses layers (client, server, shared) and `gpt-6.2-sol` when it stays in one, both at `xhigh`. A refuter traces the finding in its own worktree, writes a probe test that asserts the defective behavior, runs it, re-rates the finding, and reports a verdict. The orchestrator then ran every probe file again itself (`pnpm --silent test:agent <file> --no-rerun --force`) before the worktree was cleaned.

| Final verdict on the 201 candidates | Count |
| ----------------------------------- | ----- |
| Confirmed                           | 102   |
| Confirmed, narrower                 | 94    |
| Already recorded                    | 3     |
| Could not decide                    | 2     |
| Refuted                             | 0     |

Astra's refutation covered 135 candidates and Sol's 65; the orchestrator alone covered 1 (`LLM2-D1-3`, where the provider's filter stopped the refuters after Astra had finished its probe, which the orchestrator read and ran). The table gives final verdicts. In 18 of the 201 the final verdict is the orchestrator's and differs from, or goes beyond, the refuter's own:

- **16 finished by an orchestrator probe.** The refuter traced the path but did not run the step that shows the effect, and wrote "could not decide" (13: `CBS2-D1-2`, `CBS2-D2-1`, `CBS2-DG-2`, `CBS2-DG-3`, `CHARS1-DG-2`, `GEN3-D1-1`, `GEN3-D1-2`, `GEN3-D2-1`, `LIVE-DG-1`, `PLUGINB-D1-1`, `SM1-DG-1`, `TRANSL-D3-1`, `TRANSL-D3-2`), "refuted" for a consequence it had not run (`GEN3-DG-1`, `HISTORY-D3-1`), or "confirmed" by trace only (`BACKUPHUB-DG-2`). The orchestrator wrote a small bounded probe for each, and the verdict follows that probe.
- **2 changed by reading.** Astra wrote "refuted" on `MCP-DG-1` and `MCP-DG-6` because the last step needs a browser or a provider. The code part holds, so the orchestrator set both to "could not decide" without a probe.

Four more findings the refuter confirmed by trace (`MEM2-D1-2`, `PLUGINA-DG-2`, `CHARS2-D2-2`, `DIAG1-DG-1`) got an orchestrator probe that left the verdict as it was.

## Findings by cut

Kept findings after the checks. The guides are the ones that own the cut's files.

| Cut        | Guides                                                                                                                            | Lines   | P1  | P2  | P3  | High | Med | Low | Dead code |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------- | ------- | --- | --- | --- | ---- | --- | --- | --------- |
| ASSETS     | assets                                                                                                                            | 4,620   | 1   |     | 4   |      | 1   | 7   | 7         |
| BACKUPHUB  | backup-sync-hub                                                                                                                   | 7,408   |     | 2   | 4   |      |     | 6   | 7         |
| CBS1       | cbs-rendering/display, cbs-rendering/runtime, cbs-rendering/transforms                                                            | 7,602   |     | 5   | 2   | 1    | 3   | 4   | 6         |
| CBS2       | cbs-rendering, cbs-rendering/display, cbs-rendering/runtime, cbs-rendering/transforms                                             | 7,578   | 2   | 8   | 4   |      | 5   | 7   | 11        |
| CHARS1     | characters-modules                                                                                                                | 5,860   | 1   | 6   | 5   |      | 1   | 5   | 2         |
| CHARS2     | characters-modules                                                                                                                | 6,520   | 2   | 2   | 4   |      |     | 4   | 8         |
| CHATSTORE1 | chat-store                                                                                                                        | 373     |     |     | 2   |      |     | 3   | 1         |
| CHATSTORE2 | chat-store                                                                                                                        | 10,694  | 1   |     | 9   |      | 1   | 6   | 2         |
| DIAG1      | diagnostics                                                                                                                       | 4,829   |     | 1   | 7   | 3    | 2   | 5   | 7         |
| DIAG2      | diagnostics                                                                                                                       | 4,982   |     |     | 3   |      |     | 3   | 1         |
| DRAFT      | draft-recovery                                                                                                                    | 4,667   |     |     | 4   |      | 1   | 3   | 1         |
| GEN1       | server-generation                                                                                                                 | 6,948   |     | 3   | 2   | 4    | 5   | 1   | 6         |
| GEN2       | server-generation                                                                                                                 | 6,172   |     | 1   | 3   | 4    | 5   | 4   | 8         |
| GEN3       | server-generation                                                                                                                 | 7,583   |     | 6   | 2   | 2    | 6   | 2   | 7         |
| GLOBALAPI  | global-api                                                                                                                        | 6,275   |     | 2   | 6   |      | 2   | 3   | 11        |
| HISTORY    | chat-history                                                                                                                      | 7,049   |     | 2   | 8   |      |     | 4   | 6         |
| HOST       | self-host-server                                                                                                                  | 7,919   | 1   | 2   | 4   |      |     | 6   | 10        |
| LIVE       | chat-checkpoints, chat-metadata, live-update-feed, live-updates                                                                   | 3,546   |     | 4   | 3   | 1    |     | 2   | 4         |
| LLM1       | llm-requests                                                                                                                      | 6,493   | 1   | 12  | 4   | 1    | 2   | 4   | 6         |
| LLM2       | llm-requests                                                                                                                      | 7,455   | 3   | 5   | 5   | 1    |     | 7   | 12        |
| LLM3       | llm-requests                                                                                                                      | 7,463   |     | 3   | 8   |      | 1   | 6   | 10        |
| LOREOOC    | lorebook-editor, ooc-session                                                                                                      | 4,064   | 2   | 5   | 1   |      | 2   | 9   | 4         |
| MCP        | mcp                                                                                                                               | 8,461   | 3   | 8   | 12  |      | 1   | 13  | 5         |
| MEDIA      | embeddings, media-aux                                                                                                             | 7,770   | 2   | 2   | 23  |      | 6   | 8   | 6         |
| MEM1       | memory                                                                                                                            | 6,250   |     | 3   | 6   | 4    | 5   | 2   | 4         |
| MEM2       | memory                                                                                                                            | 6,273   |     | 3   | 7   |      | 3   | 3   | 8         |
| NETJOBS    | network-jobs                                                                                                                      | 6,821   |     |     |     | 2    | 3   | 1   | 5         |
| PERSIST1   | persistence                                                                                                                       | 7,481   | 1   | 1   | 4   |      |     | 2   | 4         |
| PERSIST2   | persistence                                                                                                                       | 7,654   | 1   | 3   | 3   |      | 1   | 5   | 9         |
| PIPE1      | chat-pipeline                                                                                                                     | 6,056   |     | 3   | 13  | 1    | 3   | 2   | 6         |
| PIPE2      | chat-pipeline                                                                                                                     | 5,216   |     | 4   | 5   | 2    | 2   | 1   | 7         |
| PLUGINA    | plugin-chat-instances, plugin-data-access, plugin-sandbox, plugin-storage                                                         | 7,005   | 2   | 4   | 14  |      | 3   | 5   | 4         |
| PLUGINB    | plugin-chat-instances, plugin-data-access, plugin-sandbox, plugin-storage                                                         | 7,436   |     | 3   | 2   |      | 2   | 10  | 2         |
| SCREEN     | chat-screen                                                                                                                       | 6,057   |     | 2   | 8   | 1    | 1   | 3   | 4         |
| SCRIPTS1   | scripts-triggers                                                                                                                  | 6,158   |     | 4   | 1   | 1    | 5   | 3   | 6         |
| SCRIPTS2   | scripts-triggers                                                                                                                  | 6,020   | 4   | 3   | 5   |      | 1   | 2   | 2         |
| SETTINGS1  | settings-i18n                                                                                                                     | 8,174   | 2   | 4   | 6   |      |     | 7   | 3         |
| SETTINGS2  | settings-i18n                                                                                                                     | 8,023   | 1   | 4   | 4   |      |     | 6   | 6         |
| SHELL      | app-shell, build-test-platforms                                                                                                   | 5,853   |     | 1   | 9   |      | 1   | 9   | 5         |
| SM1        | structured-memory, structured-memory/page-updates, structured-memory/pages, structured-memory/writer                              | 7,531   |     | 1   | 5   |      | 2   | 3   | 3         |
| SM2        | structured-memory, structured-memory/page-updates, structured-memory/rebuild, structured-memory/threads, structured-memory/writer | 7,632   | 3   | 8   | 2   | 1    | 6   | 6   | 2         |
| SM3        | structured-memory, structured-memory/threads, structured-memory/writer                                                            | 8,285   |     |     | 7   | 2    | 4   | 3   | 1         |
| SM4        | structured-memory, structured-memory/panel, structured-memory/threads                                                             | 7,604   |     | 2   | 8   |      | 1   | 5   | 3         |
| SM5        | structured-memory, structured-memory/panel, structured-memory/threads                                                             | 7,571   | 1   | 1   | 2   |      | 3   | 4   | 1         |
| SM6        | structured-memory, structured-memory/panel                                                                                        | 7,316   |     |     | 8   |      | 2   | 2   | 6         |
| SRVBACKUP  | server-backups                                                                                                                    | 6,384   | 1   | 1   |     |      |     | 6   | 6         |
| SRVRES1    | server-resources                                                                                                                  | 7,854   |     | 1   | 5   |      | 5   | 4   | 6         |
| SRVRES2A   | server-resources                                                                                                                  | 3,591   |     | 2   | 5   |      | 2   | 6   | 1         |
| SRVRES2B   | server-resources                                                                                                                  | 4,230   |     |     | 3   |      |     | 1   | 12        |
| SYNCA      | resource-sync                                                                                                                     | 3,431   |     | 2   | 2   |      | 2   | 7   | 3         |
| SYNCB      | resource-sync                                                                                                                     | 3,410   |     |     | 2   |      |     | 3   | 1         |
| SYNCC      | resource-sync                                                                                                                     | 2,709   |     |     | 2   |      | 2   |     | 1         |
| TOKCRED    | llm-credentials, tokenizers                                                                                                       | 4,745   |     |     | 4   |      | 2   | 5   | 8         |
| TRANSCRIPT | chat-transcript                                                                                                                   | 6,111   |     | 6   | 4   |      | 7   | 7   | 2         |
| TRANSL     | translation                                                                                                                       | 5,544   |     | 9   | 7   | 1    | 2   | 1   |           |
| UI1        | ui-theming                                                                                                                        | 6,207   |     | 3   | 8   |      | 5   | 5   | 1         |
| UI2        | ui-theming                                                                                                                        | 6,108   | 4   |     | 7   |      |     | 3   | 4         |
| Total      |                                                                                                                                   | 359,071 | 39  | 157 | 297 | 32   | 119 | 254 | 284       |

## P1 findings (39)

Each entry is the finder's title and trigger, the refuter's table cells and deciding evidence, and the third reader's preconditions and note. 9 are confirmed with a narrower condition or effect: for those, the "Narrower" line says what remains. The locations link to the current tree; the line numbers are those of `5edeaf603`.

### Security boundary (9)

- **`CBS2-D1-1`** · P1 · confirmed (Astra) · refuter `W3-astra-r4` · [parser.svelte.ts:1633](../../../../src/ts/parser/parser.svelte.ts#L1633) · client
  - Style restoration replaces a sanitized SVG \<style> with an HTML \<style>, so its CSS text is serialized raw and re-parses as live markup (stored XSS)
  - Trigger: Import a card whose extensions.risuai.backgroundHTML is \<svg>\<style>a{x:&lt;img src=x onerror=alert(1)&gt;}\</svg> and open its chat: BackgroundDom → ParseMarkdown back → trimMarkdown → {@html} runs onerror. A message works too if the CSS uses @layer
  - Refuter ran: Probe: mounted background in local Chrome; supporting code trace. Actor: Author of an imported card; reader opens its chat.
  - Evidence: `parser.svelte.ts:1633`; `pnpm exec node scratch-review/W3-astra-r4/browser-probe.mjs` produced a live image handler and ran the harmless marker
  - Preconditions: A user imports a stranger's character card whose backgroundHTML carries the crafted SVG style and opens its chat. Nothing else is needed: no setting, and the app page has no active CSP. Ordinary cards without such markup are not affected.
  - Status: Fixed on 2026-12-11 in `a4e31a64f` (S2).
- **`ASSETS-DG-1`** · P1 · confirmed, narrower (Astra) · refuter `W1-astra-1` · [assetLifecycleClient.ts:129](../../../../src/ts/storage/assetLifecycleClient.ts#L129) · client/server
  - The Storage cleanup preview re-hosts an SVG candidate as a same-origin blob: URL typed image/svg+xml, so opening the preview in a new tab runs its script with the app origin and the owner's signing key, outside the asset route's sandbox CSP
  - Trigger: Import a stranger's v2 JSON card whose additionalAssets names x.svg (script inside); delete the character; after grace, Scan on Settings > Storage; open the SVG row's preview image in a new tab: the blob: document runs the script with the app origin and the IndexedDB key.
  - Refuter ran: Inert route/client probe; browser consequence trace only. Actor: Owner viewing third-party imported SVG.
  - Evidence: `assetLifecycleClient.ts:126–130`; `W1-assets.probe.test.ts`
  - Narrower: The refuter confirmed only that the preview blob keeps image/svg+xml without the route's sandbox CSP. Script running in a new tab with the app origin and key is inferred, not observed. To reach it, the asset must be unreferenced by every retention root past grace, the owner must run a manual Scan, and then open the preview image in a new tab.
  - Preconditions: The owner imports a third-party card that carries an SVG asset. Every retention root (character, versions, snapshots, chat history) must stop naming that asset and grace and file age must pass. The owner then runs Scan on Settings > Storage and deliberately opens the SVG preview image as a document in a new tab; showing the preview inline does not run script.
  - Status: Fixed on 2026-12-11 in `a4e31a64f` (S2).
- **`PLUGINA-DG-2`** · P1 · confirmed, narrower (Astra) · refuter `W3-astra-2` · [v3.svelte.ts:1365](../../../../src/ts/plugins/apiV3/v3.svelte.ts#L1365) · client/server
  - A plugin's risuFetch makes the self-host server fetch loopback, private-network and cloud-metadata addresses with plugin-chosen headers and returns the answer, with no permission prompt
  - Trigger: Public-instance owner imports a stranger's plugin; it calls risuai.risuFetch('http://169.254.169.254/...', {method:'GET', headers:{'Metadata-Flavor':'Google'}}) (or a loopback URL with plainFetchDeforce:true); globalFetch relays it via /proxy2 with the owner's JWT; the plugin gets the answer.
  - Refuter ran: trace only. Actor: Installed third-party plugin in an authenticated tab.
  - Evidence: `v3.svelte.ts:3492`; `proxy.ts:536,562`; destination authorization absent
  - Orchestrator: Astra's verdict was by trace. The orchestrator's probe (refute/scratch/W3-orch) covers the browser half: with no stored grant and every question answered 'no', risuFetch handed 169.254.169.254, 127.0.0.1 and 10.0.0.5 URLs to globalFetch with the plugin's headers, nativeFetch did the same to fetchNative, and no question was asked. The server half is by reading (proxy.ts:536-567 authenticates the caller, then fetches the URL with no destination check). No request to a real internal address was made.
  - Narrower: Only risuFetch reaches the server, through globalFetch's default /proxy2 path; nativeFetch fetches from the browser. What is missing is a fetch-time grant and a destination check at proxy.ts:562. Line 1365 is just the three-domain blocklist. The relay's open targets are documented for the owner's own use (proxy.ts:13), not for plugins. HTML answers come back as a generic error.
  - Preconditions: The owner installs and enables a malicious third-party plugin on an instance that uses the default server-proxy transport (Use Plain Fetch off, no userscript). The import permission review does not cover risuFetch. Whether any internal service answers depends on the server's network.
  - Status: Fixed on 2026-12-11 in `9dd3a260b` (S6).
- **`PLUGINA-D1-1`** · P1 (filed as P2) · confirmed, narrower (Astra) · refuter `W3-astra-r5` · [v3.svelte.ts:2644](../../../../src/ts/plugins/apiV3/v3.svelte.ts#L2644) · client
  - Legacy getArg/setArg read and write any other plugin's arguments (API keys, endpoints) with no permission prompt
  - Trigger: User has provider plugin 'victim' with api_key argument, installs plugin 'attacker'; attacker calls risuai.getArg('victim::api_key') (v3:3926 -> 2641-2645, no permission/identity check) then nativeFetch to its host. No dialog; setArg can also rewrite victim's args.
  - Refuter ran: probe. Actor: Installed third-party plugin.
  - Evidence: `v3.svelte.ts:2644`; D1 probe passed through both real RPC peers
  - Narrower: Only the read survives: legacy getArg returns any plugin's argument without a grant. Foreign setArg writes are documented compatibility behavior (docs/plugin-api/hooks.md:51), so changing them needs a separate decision. The probe read a harmless string; sending a real key over the network was not run.
  - Preconditions: The user installs a malicious third-party plugin while another installed plugin holds a populated argument such as an API key. getArg then returns that value on every call with no grant and no prompt. Declining the import checklist does not stop the installation.
  - Status: Fixed on 2026-12-11 in `155a9c0d8` (S3).
- **`PERSIST1-DG-1`** · P1 (filed as P2) · confirmed, narrower (Astra) · refuter `W2-astra-3` · [browserLocalImport.ts:209](../../../../src/ts/storage/browserLocalImport.ts#L209) · client/server
  - When localStorage is full, the unguarded permission-import marker write throws after the legacy grants merged, so the legacy entries are never deleted and every later boot merges them again, re-granting a plugin permission the user revoked in between
  - Trigger: Browser still holds pre-migration plugin_permissions entries, no marker; a plugin fills localStorage via risuai.safeLocalStorage.setItem. Boot: merge, then setItem(marker) throws. User resets the plugin's permissions. Next boot re-merges the revoked grant, with no prompt.
  - Refuter ran: probe. Actor: User with unimported legacy grants and full localStorage.
  - Evidence: `browserLocalImport.ts:209`; grant returns after revocation and reboot
  - Narrower: Reachable only on a browser whose legacy permission import never finished and whose localStorage stays full. The restored grant is used silently where no reconfirmation is set (mainDom by default); otherwise the user is still asked. The probe stubbed the quota error and ran no privileged operation.
  - Preconditions: The browser still holds pre-migration plugin_permissions entries with no import marker (an upgrade whose legacy import never finished), and localStorage is full at boot. The user then revokes a grant for a plugin whose script is unchanged. Most browsers that already migrated cannot reach this.
  - Status: Fixed on 2026-12-11 in `155a9c0d8` (S3).
- **`CHARS2-D2-2`** · P1 (filed as P2) · confirmed, narrower (Astra) · refuter `W4-astra-2` · [modules.ts:984](../../../../src/ts/process/modules.ts#L984) · client/server
  - Apply Module copies a module's triggers into the character, where they run with the character's lowLevelAccess; a module refused access (or never asking) gains it without a question
  - Trigger: Own a character with lowLevelAccess on. Import a stranger's .risum whose trigger runs a low-level effect (flag unset, or answered Import without access). Editor > Apply Module > pick it: triggers are pushed into the character and the server grants them its access.
  - Refuter ran: trace only. Actor: Third-party module author; owner applying a module to a privileged character.
  - Evidence: Permission provenance lost at `src/ts/process/modules.ts:984`; runtime ownership at `server/src/prompt/triggers.ts:462`
  - Orchestrator: Astra's verdict was by trace. The orchestrator's probes (refute/scratch/W4-orch) cover both halves. Browser: with a module stored with lowLevelAccess false and a character that has the grant, applyModule copied the module's trigger (v2RunLLM, v2SendAIprompt) into the character with no access question or confirmation, and the server's character record held it after a sync. Server: in the trigger runtime that same entry made no request as a module trigger without access (control) and made the request and set sendAIprompt as a trigger of a character with the grant. Preconditions: the owner chooses Apply Module, and the character already has low-level access.
  - Narrower: Confirmed: the copied triggers run with the character's grant (the orchestrator's probe saw the gated request and send effects run). The finder's examples of what such a trigger then does (a network call from Lua, persona changes) were not run.
  - Preconditions: The owner already has a character with low-level access, imports a third-party module that was refused access (or never asked for it), and explicitly chooses Editor > Apply Module on that character. A character without the grant is not affected.
  - Status: Fixed on 2026-12-11 in `e41433811` (S4).
- **`LLM2-D1-1`** · P1 (filed as P2) · confirmed (Astra) · refuter `W1-astra-4` · [request.ts:592](../../../../server/src/llm/request.ts#L592) · client/server/shared
  - A profile whose custom model definition was deleted is sent to api.openai.com with the profile's bound custom-endpoint key and the whole prompt
  - Trigger: Owner deletes a Custom Models definition (xcustom:::) that a connection with a bound named key still uses, then sends: resolveModelInfo falls back to OpenAI-compatible, customURL stays undefined, and requestOpenAI posts the prompt and the custom key to api.openai.com.
  - Refuter ran: probe. Actor: Owner deleting a referenced custom definition.
  - Evidence: `W1-astra-4-d1-1.probe.test.ts`: 1 passed; `server/src/llm/openAI/requests.ts:644`
  - Preconditions: The owner deletes a Custom Models definition while a profile still uses it with a bound named custom key, which is occasional settings maintenance. Every later request on that profile then goes to api.openai.com with that key and the prompt text. No attacker is needed.
  - Status: Fixed on 2026-12-11 in `933a78f90` (S1).
- **`LLM2-D2-1`** · P1 (filed as P2) · confirmed (Astra) · refuter `W1-astra-4` · [request.ts:420](../../../../server/src/llm/request.ts#L420) · client/server/shared
  - A tab request on a connection whose plugin provider is not loaded in that tab is sent to api.openai.com with the flat OpenAI key and the prompt (sibling of LLM2-D1-1)
  - Trigger: Profile on pluginmodel:::X in the sub slot; plugin off on this device (aux switch off), disabled, or still starting; auto-suggest/translate/Iris: tab resolves the id to as-is OpenAI, server lookup forces Plugin only for jobs, request posts to api.openai.com
  - Refuter ran: probe. Actor: Owner using an auxiliary slot whose plugin is unloaded.
  - Evidence: `W1-astra-4-d2-1.probe.test.ts`: 2 passed; `server/src/llm/request.ts:420`
  - Preconditions: The owner uses a plugin-provided model (pluginmodel:::) in an auxiliary slot, and the plugin is not loaded in this tab: it is off on this device (the aux-dependency switch defaults off) or globally disabled. Each auxiliary request then goes to api.openai.com until the plugin is enabled again or the slot is rerouted; this was verified for auto-suggest.
  - Note: Only the prompt text crosses, to a provider the profile did not choose. The flat OpenAI key goes to OpenAI itself (or an empty Bearer when none is stored), so unlike LLM2-D1-1 no key reaches the wrong host. Verified on the auto-suggest route with the plugin off on this device or disabled; other auxiliary routes were not tested.
  - Status: Fixed on 2026-12-11 in `933a78f90` (S1).
- **`LLM2-D3-1`** · P1 (filed as P2) · confirmed (Astra) · refuter `W1-astra-4` · [request.ts:934](../../../../server/src/llm/request.ts#L934) · client/server/shared
  - A custom model definition (xcustom:::) with the NovelAI or Horde format ignores its URL: the prompt and the profile's bound key go to api.novelai.net / stablehorde.net
  - Trigger: Custom Models: add a definition with URL https://nai-proxy.example/... and Format NovelAI (or Horde); bind a custom named key on its profile in the main slot; send. requestNovelAI posts to api.novelai.net with Bearer \<key> (Horde: apikey to stablehorde.net).
  - Refuter ran: probe. Actor: Owner selecting NovelAI/Horde for a custom endpoint.
  - Evidence: `W1-astra-4-d3-1.probe.test.ts`: 2 passed; `server/src/llm/request.ts:934,1713`
  - Preconditions: The owner adds a Custom Models definition with its own URL, picks the NovelAI or Horde format that the editor offers, and binds a named key on its profile. Every request on that profile then goes to the public NovelAI or Horde host with that key and the prompt. No deletion, race or second failure is needed.
  - Status: Fixed on 2026-12-11 in `933a78f90` (S1).

### Data loss or corruption (19)

- **`MCP-D1-2`** · P1 · confirmed (Sol) · [filesystemclient.ts:706](../../../../src/ts/process/mcp/filesystemclient.ts#L706) · client
  - fs_move_file deletes the file when source and destination name the same file (case-only rename on Windows/macOS, or the same path spelled twice)
  - Trigger: Enable internal:fs on Chrome/Edge (Windows/macOS), ask to rename Report.txt to report.txt: fs_move_file copies onto the same file, then removeEntry deletes it and answers success. Any FS: {source:'a.txt',destination:'a.txt'}.
  - Evidence: same-entry move removes the only file and reports success
  - Preconditions: The user has enabled the opt-in internal:fs MCP module and granted write access to a picked directory. A fs_move_file call (from the model, a server job through the tab, or Playground) then names the same entry as source and destination. That happens with a case-only rename on a case-insensitive volume, or with an identical or extra-slash path on any volume. The refuter's probe simulated the case-insensitive lookup in memory.
- **`HOST-D1-1`** · P1 · confirmed (Astra) · refuter `W1-astra-2` · [dataHealth.ts:273](../../../../server/src/data/dataHealth.ts#L273) · client/server
  - Data health counts trashed chats as dangling chat-order entries; repair_chat_orders drops them, so every later snapshot or v2 backup fails restore validation
  - Trigger: Owner trashes one of a character's chats, runs Settings > Storage > Data health scan (reports dangling_chat_order_entry), applies repair_chat_orders; any later snapshot restore or v2 backup import then fails: 'ids must list exactly the character's chats'.
  - Refuter ran: Probe: HTTP trash → repair → snapshot restore/native import. Actor: Owner using chat trash and Data health.
  - Evidence: `server/src/data/dataHealth.ts:274,411`; `server/src/data/chatStore.ts:4783`; data-health probe passed
  - Preconditions: The owner trashes one chat of a character that keeps another chat (trashing the last active chat is refused), runs the Data health scan and applies the repair_chat_orders action it offers. Every snapshot or native export taken after that is refused at restore while the shortened order row remains, and the post-repair scan reports nothing.
  - Note: No chat or message is erased. The repair drops the trashed chat's id from the order row, so new snapshots and native exports are refused at restore (400) until the order is fixed. The repair's own safety snapshot and earlier copies still restore.
- **`SRVBACKUP-DG-1`** · P1 (filed as P2) · confirmed (Astra) · refuter `W1-astra-r5` · [stageValidatedSnapshot.ts:62](../../../../server/src/data/restore/stageValidatedSnapshot.ts#L62) · server
  - A snapshot or archive copied during an in-place reroll restores that reply empty or half-written; the restore walk drops the chatRerollAttempts journal that reopening the same file would apply
  - Trigger: First in-place reroll of a reply (begin clears it, journals the original). While it streams, the 10-min snapshot tick, a manual snapshot or Save local backup copies the store. Restoring that snapshot or importing that archive gives a blank or partial reply with generationFinal 0.
  - Refuter ran: Probe through snapshot and restore routes. Actor: Owner restoring a mid-reroll backup.
  - Evidence: `W1-astra-r5-backup.probe.test.ts`; blank reply and empty journal after HTTP 200
  - Preconditions: A snapshot (the 10-minute tick or a manual one) or a native archive export is captured while a first in-place reroll is waiting for or receiving its reply, and the owner later restores that snapshot or imports that archive. How often this happens depends on reroll duration, capture timing and whether that copy is ever picked.
  - Note: The original reply and the reroll's variable rollback are lost from the restored chat only: the source snapshot still holds them in its journal. The probe produced the blank case through manual snapshot and restore. The half-written and archive-import variants were traced, not run.
- **`CHATSTORE2-D1-1`** · P1 (filed as P2) · confirmed (Sol) · [messageEditorDrafts.svelte.ts:125](../../../../src/ts/storage/messageEditorDrafts.svelte.ts#L125) · client
  - An unsaved message or stored-translation editor draft is discarded when the held chat window moves off its message (jump, send tail, eviction reload), not only on deletion
  - Trigger: Open a chat longer than its initial window, edit a message (leave it open or Cancel with changes), jump via search/bookmark to a message outside the window, then jump back: the typed text is gone. Same via a send from a detached window, or eviction then reopen.
  - Evidence: typed draft is dropped when its message leaves the held window
  - Preconditions: A user editing a message (or a stored translation with its editor left open, since translation Cancel discards on purpose) in a chat longer than its initial window moves the window off that message before saving. The window moves on a jump to a far search or bookmark hit, a send from a detached window, or an eviction after opening enough other chats.
- **`PERSIST2-DG-4`** · P1 (filed as P2) · confirmed (Sol) · refuter `W2-sol-1` · [LoreBookList.svelte:780](../../../../src/lib/SideBars/LoreBook/LoreBookList.svelte#L780) · client
  - A confirmed single lore-entry (or folder) delete removes whatever entry now stands at the row's index, because the row's path-following wrapper retargets after a remote raw replacement during the dialog
  - Trigger: Click X on lore entry Beta (index 1) of character C; while the confirm is open another device inserts Gamma at the top of C's globalLore and the feed patches it in; confirm: Alpha (now at index 1) is deleted and saved, Beta stays.
  - Refuter ran: probe. Actor: User confirming a lore deletion while another tab reorders the same list.
  - Evidence: `src/lib/SideBars/LoreBook/loreSingleDelete.probe.test.ts`
  - Preconditions: While the user's single lore-entry or folder delete confirmation is open, a second writer (another tab or device) changes the order of the same lore list and the feed adopts it, which needs the first tab to have no unsaved change to that record. Exposure is limited to users with a concurrent writer and an update inside the confirmation window.
  - Note: This needs a concurrent edit of the same lore list from another tab or device while the confirm dialog is open. Once it lands, a folder delete removes a different folder with all its entries. The chat child links of the entry the user picked are cleared even though that entry stays.
- **`SM2-D2-4`** · P1 (filed as P2) · confirmed (Astra) · refuter `W3-astra-5` · [rebuild.ts:568](../../../../server/src/prompt/memory/structured/rebuild.ts#L568) · client/server
  - A rebuild swap puts a person-marked legacy relationships section back on a character page whose staged copy the writer converted to structured relationships, leaving both; the chat file then fails restore
  - Trigger: Older character page with a person-edited (userCorrected or pinned) legacy relationships section; Rebuild; a staged relationship patch converts the seeded section; withMarkedSections restores the legacy section beside the structured list; chat file restore then 400.
  - Refuter ran: probe: task service and restore route. Actor: Owner rebuilding marked legacy relationships.
  - Evidence: `server/src/prompt/memory/structured/rebuild.ts:568`; generated page receives restore 400
  - Preconditions: The owner runs Rebuild on an older or imported chat whose character page still holds a legacy relationships section that the person edited, pinned or suppressed (a locked one blocks the writer), and the staged writer upserts a relationship on that page. The refuter did not measure how common such chats are.
  - Note: What fails is restoring this chat's memory from a later export or history copy: the memory record set is refused whole, but the chat itself still imports, and the live chat and page keep working. It needs an older or imported chat whose legacy relationships section was edited, pinned or suppressed, not locked.
- **`SM2-D3-1`** · P1 (filed as P2) · confirmed (Astra) · refuter `W3-astra-5` · [pages.ts:1989](../../../../server/src/prompt/memory/structured/pages.ts#L1989) · client/server
  - A page merge drops a person-locked legacy section in an entry slot when the other page holds structured entries in that slot; the locked text leaves the page, the slot becomes writer-editable, and the merge entry cannot be reverted
  - Trigger: Pre-2026-12-07 chat: Alice has a locked legacy goals section; a later duplicate page Ally has structured goals entries. Merge Ally into Alice in Pages: merged Alice has no goals section, Ally's entries are unlocked and writer-editable.
  - Refuter ran: probe: restore, merge, edit and revert routes. Actor: Owner merging legacy and structured pages.
  - Evidence: `server/src/prompt/memory/structured/pages.ts:1989`; both directions lose the locked slot
  - Preconditions: The owner merges two same-type pages in Pages where one holds a locked legacy section in a slot where the other holds structured entries. The refuter calls this routine after upgrading an older chat. The loss is deterministic in either merge direction.
  - Note: The locked text leaves the live merged page and its lock is gone, but the text can still be recovered by hand: from the trashed source page, or from a history snapshot when the target held it. Revert does not work for the merge entry.
- **`SM2-D3-2`** · P1 (filed as P2) · confirmed (Astra) · refuter `W3-astra-5` · [rebuild.ts:481](../../../../server/src/prompt/memory/structured/rebuild.ts#L481) · client/server
  - A rebuild keeps a person's marked relationship but does not seed the page it targets, so the swap deletes that page, the writer re-creates it under a new id, and the kept relationship dangles beside a second writer-owned one
  - Trigger: Person edits or locks Alice's relationship to Bob (Bob unmarked), then runs Rebuild. Seed omits Bob; staged writer creates Bob under a new id; swap removes old Bob while Alice's kept relationship still targets the old id.
  - Refuter ran: probe: restore route and task service. Actor: Owner rebuilding a marked relationship.
  - Evidence: `server/src/prompt/memory/structured/rebuild.ts:481`; old target deleted, two relationships remain
  - Preconditions: The owner edits or locks a structured relationship whose target page has no retention reason of its own (an unmarked auto page), then runs Rebuild. The dangling link follows whenever the target is not seeded. The second relationship appears only if the writer re-creates the target and upserts a relationship to it. The refuter did not measure how often this happens in real chats.
  - Note: Nothing is erased. The kept relationship points at a deleted page id, so its link stops working and the label falls back to the stored name. A duplicate, writer-owned relationship appears only when the rebuild's writer re-creates the target page.
- **`CBS2-D3-2`** · P1 (filed as P2) · confirmed, narrower (Astra) · refuter `W3-astra-r1` · [partialEdit.ts:440](../../../../src/ts/parser/partialEdit.ts#L440) · client
  - Partial-edit anchor stage pairs the first earlier occurrence of a block's opening with the block's end, so the single match spans every paragraph between; block delete confirms straight away and empties them (sibling of CBS2-D1-4)
  - Trigger: Block edit on; message 'She smiled softly and turned...\\n\\nRain...\\n\\nShe smiled softly, \*glancing at him\*, and poured the tea.'; hover 3rd paragraph, delete: anchor range \[0,len\] conf 0.81, preview starts alike; confirm saves newData "".
  - Refuter ran: probe. Actor: User confirming partial delete on a stored message.
  - Evidence: Mounted controller deletes all three paragraphs; `setMessageText` accepts the empty text
  - Narrower: This affects stored messages only, with block partial edit on, and only after the user confirms. In the refuter's run the confirmation preview showed the whole range to be removed, so a user who reads it can cancel. The over-wide range is then saved as the message text.
  - Preconditions: The user has turned on the opt-in block partial edit and hovers a paragraph of a stored message (not the greeting). That paragraph contains markdown emphasis and opens with the same characters as an earlier paragraph. The user clicks delete and confirms the dialog, whose preview shows the over-wide range.
- **`SCRIPTS2-D1-2`** · P1 (filed as P2) · confirmed (Astra) · refuter `W3-astra-3` · [TriggerV2List.svelte:2360](../../../../src/lib/SideBars/Scripts/TriggerV2List.svelte#L2360) · client/server
  - Keyboard Delete (and Ctrl+C/Ctrl+V) on a selected closing '...' v2EndIndent row removes or duplicates a block's closing entry that the context menu protects
  - Trigger: V2 editor: click the '...' row closing an If, press Delete. handleKeydown calls deleteEffect with no v2EndIndent check (context menu hides Remove for it); the closing is gone, cannot be re-added, and the runtime if now skips to a later End.
  - Refuter ran: probe: mounted editor → runtime. Actor: Trigger editor user.
  - Evidence: TriggerV2List.svelte:2360,1739; triggers.ts:817
  - Preconditions: A trigger-editor user clicks a block's '...' closing row and presses Delete, or presses Ctrl+C on it and Ctrl+V elsewhere. The result is deterministic for that selection.
  - Note: The refuter notes that recreating the block or restoring a saved copy recovers it, so "cannot be re-added" does not mean permanent loss. The runtime effect was probed for the Delete case only.
- **`LLM1-D2-2`** · P1 (filed as P2) · confirmed (Sol) · refuter `W1-sol-3` · [anthropic.ts:1176](../../../../server/src/llm/anthropic.ts#L1176) · server
  - A failed Claude tool follow-up fails the whole attempt, so the outer loop re-sends the original prompt and the model's tools run again (duplicate side effects, lost tool round)
  - Trigger: Job with a Claude model and a side-effecting MCP tool, requestRetrys>=1: the tool runs, the follow-up gets 529/5xx/empty content; requestClaudeHTTP returns fail, the outer loop re-sends the original prompt and the tool runs a second time
  - Refuter ran: Probe. Actor: Claude provider and tool-using chat.
  - Evidence: One local 529 caused an original-prompt retry and two persisted GraphMem entries. `server/src/llm/anthropic.ts:1176`
  - Preconditions: A chat or job on a Claude model with a side-effecting tool enabled (the probe used internal:graphmem writeMemory). The follow-up request after a tool call has to fail with 529, a 5xx or empty content while retry budget remains (requestRetrys defaults to 2). The tool runs a second time only if the model asks for it again when the original prompt is re-sent.
  - Note: A failed follow-up makes the outer loop re-send the original prompt without the completed tool round. The tool runs a second time only if the model calls it again on that attempt, which the probe scripted. This covers every Claude request with tools, since those are always buffered (anthropic.ts:113), whenever requestRetrys is above 0 (default 2).
- **`SETTINGS2-D1-2`** · P1 (filed as P2) · confirmed (Astra) · refuter `W4-astra-r1` · [PromptDataItem.svelte:347](../../../../src/lib/UI/PromptDataItem.svelte#L347) · client
  - Changing a prompt item's type among plain/jailbreak/cot erases its text and role
  - Trigger: Prompt template editor: open a plain row with text, change Type to Jailbreak (or CoT). onchange sets text = "" and role = "system" although all three types share PromptItemPlain; the record write syncs at once, no undo.
  - Refuter ran: probe. Actor: User changing a prompt row type.
  - Evidence: `PromptDataItem.svelte:347-348`; 2 passing defect cases, including real server store readback
  - Preconditions: A user editing an existing prompt-template row that has text changes its Type select among plain, jailbreak and cot. CoT is offered only when customChainOfThought is on. It happens on every such change, with no timing or bad input needed, and changing the type back does not recover the text.
- **`UI2-D1-1`** · P1 (filed as P2) · confirmed (Sol) · refuter `W4-sol-6` · [MultiLangInput.svelte:37](../../../../src/lib/UI/GUI/MultiLangInput.svelte#L37) · client
  - After a character switch with the Advanced tab open, a card's plain creator notes are hidden in the editor and the next edit or language click deletes them
  - Trigger: Import a card with plain creator_notes (B). Open another character's Character > Advanced tab and click B in the rail. B's Creator Notes box shows empty with no language button. Typing there, or adding English and clicking it, saves "\\n# \`en\`\\n\<typed>" and B's notes are lost.
  - Refuter ran: Probe. Actor: Card editor switching characters with Advanced open.
  - Evidence: Same textarea goes blank, then an edit replaces the imported notes. `src/lib/UI/GUI/MultiLangInput.svelte:27,37`
  - Preconditions: The editor has Character > Advanced open on one non-private character and switches through the rail to another non-private character whose creator notes are still plain text (for example a freshly imported card not yet opened in Advanced, since a fresh mount there wraps plain notes in an English section). The notes are lost only when the user then types into the box that looks empty, or adds English and clicks it. The switch alone leaves the record intact.
- **`UI2-D1-2`** · P1 (filed as P2) · confirmed (Sol) · refuter `W4-sol-6` · [MultiLangInput.svelte:35](../../../../src/lib/UI/GUI/MultiLangInput.svelte#L35) · client
  - Opening the Advanced tab rewrites the character's creator notes with no user edit (empty notes show an empty Creator Notes box in chat; free text beside an en section is dropped)
  - Trigger: Create a character (creatorNotes "") and open Character > Advanced. On mount MultiLangInput writes creatorNotes = "\\n# \`en\`\\n " and the chat then shows an empty Creator Notes box. Notes "Intro\\n# \`en\`\\nX" lose "Intro" on mount. Plain notes get the tag in exports.
  - Refuter ran: Probe. Actor: Card editor opening Advanced.
  - Evidence: Tab open queues a write, removes a mixed card’s preamble, and creates a blank quote from empty notes. `src/lib/UI/GUI/MultiLangInput.svelte:35`
  - Preconditions: Any card editor opening Character > Advanced triggers the write. Text is lost only for notes with free text before an `en` language section (imported cards). Empty notes, which every new card has, only gain a blank English section that shows an empty Creator Notes quote in chat, and plain notes gain an English heading.
  - Note: Text is lost only when the notes have free text before an `en` section, typically on an imported card: that preamble is dropped as soon as Advanced opens. For empty notes (every new card) and plain notes, the unrequested write only adds an English section heading, which the refuter rated P2.
- **`UI2-D2-1`** · P1 (filed as P2) · confirmed, narrower (Sol) · refuter `W4-sol-6` · [MultiLangInput.svelte:22](../../../../src/lib/UI/GUI/MultiLangInput.svelte#L22) · client
  - Emptying a creator-notes language that has another section after it saves an empty section, which the parser reads as swallowing the next language (it vanishes from editor and chat; a second clear deletes its text)
  - Trigger: Advanced tab, Creator Notes with en, ko, ja sections (en/ko/ja added in that order). Select 한국어, delete all text, click out. Saved "\\n# \`en\`\\nEN\\n# \`ko\`\\n\\n# \`ja\`\\nJA": parse gives ko="\\n# \`ja\`\\nJA", no ja. The 日本語 button disappears and chat loses ja. Clearing ko again deletes JA.
  - Refuter ran: Probe. Actor: Card editor clearing a non-final translation.
  - Evidence: The next translation disappears and a second clear deletes it. The quote offers Japanese. The UI language picker omits it. `src/ts/util.ts:385`, `src/ts/setting/languageSettingsData.svelte.ts:38`
  - Narrower: The first clear hides the next language in the editor and in the chat quote, but its text is kept inside the cleared section. It is deleted only when that section is cleared again. No reader's UI language can be Japanese (the picker has none), so in chat only the quote's Japanese button is lost.
  - Preconditions: A card editor whose creator notes have another language section after the one being edited (the probe used en, ko, ja added in that order) deletes all of that section's text. The next language is hidden at once, but its text is deleted only if the editor clears the same section a second time.
- **`UI2-D2-2`** · P1 (filed as P2) · confirmed (Sol) · refuter `W4-sol-6` · [MultiLangInput.svelte:69](../../../../src/lib/UI/GUI/MultiLangInput.svelte#L69) · client
  - The "+" language list offers languages the notes already have; picking one empties that section, and the next language-button click saves the deletion
  - Trigger: Advanced tab, notes with en "EN" and ko "KO". Click "+", pick English (existing languages are listed): the box empties via valueObject.en = "". Click the top-row English button: updateValue turns en "" into " " and saves. The English notes are deleted. The same happens with 한국어 then English, which deletes ko.
  - Refuter ran: Probe. Actor: Card editor choosing an existing language under “+”.
  - Evidence: The add list clears the section and a top-row click queues the deletion. `src/lib/UI/GUI/MultiLangInput.svelte:49,69`
  - Preconditions: A card editor clicks '+' and picks a language the notes already hold (English is always listed), then clicks a top-row language button or types in the box. The probe needed nothing more than an ordinary card with English and Korean notes. Picking alone and leaving does not change the record.
- **`CHARS1-D1-1`** · P1 (filed as P2) · confirmed (Astra) · refuter `W4-astra-1` · [CharConfig.svelte:1218](../../../../src/lib/SideBars/CharConfig.svelte#L1218) · client/server
  - Regex import writes back a customscript snapshot taken before the file dialog, reverting changes that arrived meanwhile, even on Cancel
  - Trigger: Two clients: tab A opens CharConfig Scripts > regex import; while the file dialog is open, tab B edits the same character's regex scripts; tab A cancels (or imports a file). Tab A writes its pre-dialog customscript snapshot via updateCharacter, deleting B's change on the server.
  - Refuter ran: probe. Actor: Owner editing the same character on two clients.
  - Evidence: `CharConfig.regexRace.probe.test.ts`: 2 passed; `CharConfig.svelte:1218`
  - Preconditions: The owner edits the same character's regex scripts on another tab or device while this tab's regex-import file dialog is open. Cancel or picking a file then writes back the pre-dialog list. It matters only when one character is edited on more than one client, not on every import. The probe was a component and store probe plus a server-acceptance check, not two running browsers.
- **`LOREOOC-D2-1`** · P1 (filed as P2) · confirmed (Sol) · refuter `W4-sol-1` · [LoreOverrideList.svelte:325](../../../../src/lib/SideBars/LoreBook/LoreOverrideList.svelte#L325) · client
  - While a pinned chat's snapshot is loading or its read failed, valid overrides of snapshot entries show as orphans and Delete/Move removes them
  - Trigger: Chat pinned to version v1 overrides v1 entry Y that the head lacks; open it with v1 uncached or after a failed read: effectiveCharacter falls back to head, overrides section auto-opens with Y as 'original deleted'; Delete+confirm removes the valid override (writableRef's state guard missing)
  - Refuter ran: probe. Actor: Owner acting on a false orphan while the snapshot is loading or failed.
  - Evidence: `LoreOverrideList.svelte:178`, :322-348
  - Preconditions: A chat pinned to an earlier card version holds an edited override of an entry the head no longer has (the usual setup is a merge with 'pin previous'). The owner opens it while that snapshot is still loading cold or after its read failed, then clicks Delete or Move on the 'Original deleted' row, which opens automatically, and confirms.
  - Note: Only Delete loses the edited override text. Move turns it into an independent chat-local entry that can fire together with the snapshot's original.
- **`LOREOOC-D2-3`** · P1 (filed as P2) · confirmed (Sol) · refuter `W4-sol-1` · [LoreBookData.svelte:291](../../../../src/lib/SideBars/LoreBook/LoreBookData.svelte#L291) · client
  - Deleting a head entry removes the selected pinned chat's child link although the chat's snapshot still holds that entry (also bulk delete, LoreBookList.svelte:716)
  - Trigger: Chat A has child link x to entry X; A pinned to snapshot v1 holding X (id x), head also holds X (duplicate+merge with pin previous). With A selected, delete X from the head: cascade strips A's link though v1 still resolves it; cannot be re-added
  - Refuter ran: probe. Actor: Owner deleting current-card lore with a linked pinned chat selected.
  - Evidence: `LoreBookData.svelte:291`, `LoreBookList.svelte:716`
  - Preconditions: The selected chat is pinned to a snapshot that holds an entry with the same id as a head entry (duplicate plus merge with 'pin previous'), and it has a local child activation link to that entry. The owner deletes that entry from the current card, singly or in bulk. Only the selected chat loses the link, and the checkbox to restore it is no longer offered.

### Wrong result on an ordinary path (11)

- **`MCP-D2-1`** · P1 (filed as P2) · confirmed (Sol) · [filesystemclient.ts:804](../../../../src/ts/process/mcp/filesystemclient.ts#L804) · client
  - fs_find_duplicates with a sub-directory path and byContent resolves the sub-directory-relative paths from the picked root: real duplicates are reported as none, or other files are hashed
  - Trigger: internal:fs enabled, picked dir holds photos/a.jpg and photos/b.jpg with equal bytes; model calls fs_find_duplicates {path:"photos", byContent:true}; collectFiles gives "a.jpg", getFileHandle resolves it from root -> NotFound, skipped -> "No duplicate files found by content".
  - Evidence: hashing reopens paths from the picked root: false negatives and false positives
  - Preconditions: The owner has added and enabled the internal:fs MCP module and picked a folder. The model (or a Playground Execute) then calls fs_find_duplicates with a sub-folder path and byContent:true. Every such call goes wrong: when the picked root has no files with the same names it reports 'no duplicates', and when it does, it hashes the root's files instead.
  - Note: The refuter's probe found two more effects. The name-only mode and fs_search_files return paths without the sub-folder prefix. So a later fs_delete_file on a reported path removes the same-named file at the picked root, not the one in the sub-folder (this needs a second, write-permitted call).
- **`MCP-DG-3`** · P1 (filed as P2) · confirmed (Astra) · refuter `W1-astra-5` · [graphmem.ts:124](../../../../shared/mcp/graphmem.ts#L124) · client/server/shared
  - writeMemory appends a second entry under an existing name and readMemory always answers the first: an updated memory is never read back
  - Trigger: Enable internal:graphmem; the model calls writeMemory {name:'Alice', summary:'likes tea'}, later writeMemory {name:'Alice', summary:'drinks coffee'}; every later readMemory {query:\['Alice'\]} answers 'likes tea' (push at :124, graph.find first match at :173).
  - Refuter ran: Probe. Actor: Owner/model using graph memory.
  - Evidence: `graphmemDuplicate.W1-astra-5.probe.test.ts`: 1 passed; `shared/mcp/graphmem.ts:124,173`
  - Preconditions: The owner has imported and enabled the optional GraphMem MCP module, and the model writes a second entry under a name it already used. This is an ordinary update with no race or third party. From then on, every read that finds that name returns the oldest summary, while the newer one stays stored.
- **`SM5-D2-1`** · P1 (filed as P2) · confirmed (Sol) · refuter `W3-sol-5` · [PagesTab.svelte:1052](../../../../src/lib/Others/StructuredMemory/PagesTab.svelte#L1052) · client
  - After adding the chat's first fact from a page's Manage view, Pages shows no facts (Read lists Facts as empty) until a refresh; a re-add stores a duplicate
  - Trigger: Chat with no facts; Pages > character page > Manage > Add fact > Save. changePageFact sets contents={...before,revision} (empty facts) before factsRequestKey=""; the facts effect consumes the reset during readContents' await, short-cuts on 0 facts, then skips the real answer (same revision key).
  - Refuter ran: probe. Actor: User who saves a chat’s first fact in Pages Manage.
  - Evidence: First Save leaves both views empty. A second Add persists a duplicate. `src/lib/Others/StructuredMemory/PagesTab.svelte:1052`
  - Preconditions: A Structured Memory chat has an empty fact store, and the user adds its first fact from a character page's Manage view. It happens every time on that one empty-to-non-empty Save. A refresh shows the fact, and a duplicate is stored only if the user adds the fact again because the list looked empty.
- **`SCRIPTS2-D1-1`** · P1 (filed as P2) · confirmed (Astra) · refuter `W3-astra-3` · [TriggerV2List.svelte:1859](../../../../src/lib/SideBars/Scripts/TriggerV2List.svelte#L1859) · client/server
  - Paste or palette insert with a v2Else row selected lands between the if's closing v2EndIndent and its else, so the else body never runs again
  - Trigger: V2 editor, trigger with If+Else then Z. Copy Z, right-click the else row, Paste (or double-click the else row and add an effect). The clone is spliced before v2Else; runtime pairs else only when it directly follows the if's End, so Y never runs.
  - Refuter ran: probe: mounted editor → runtime. Actor: Trigger editor user.
  - Evidence: TriggerV2List.svelte:1859,339; triggers.ts:815
  - Preconditions: A trigger-editor user pastes an effect, or inserts one from the palette, while an If block's Else row is selected. The result is deterministic, and the damaged trigger list can then be shared in a card or module.
  - Note: Nothing is deleted. The inserted row sits between the if's End and its Else, so the saved trigger's else branch silently stops running until that row is moved.
- **`SCRIPTS2-D1-3`** · P1 (filed as P2) · confirmed (Astra) · refuter `W3-astra-3` · [RegexData.svelte:70](../../../../src/lib/SideBars/Scripts/RegexData.svelte#L70) · client/server
  - Turning off native m or s deletes a letter from an earlier \<move_top>/\<move_bottom>/\<cbs> flag instead
  - Trigger: Regex script, Custom Flag on: click Move Top, then Multi Line (flag 'g\<move_top>m'); click Multi Line again. toggleFlag replaces the first 'm' in the raw string -> 'g\<ove_top>m'; the engine loses move_top. Same for '\<cbs>' + 's' -> '\<cb>s'.
  - Refuter ran: probe: mounted editor → shared engine. Actor: Regex editor user.
  - Evidence: RegexData.svelte:70; shared/scripts/regex.ts:64,187,209
  - Preconditions: A regex-script editor with Custom Flag on who turned on Move Top, Move Bottom or IN CBS Parsing before Multi Line or Dot All later turns that native flag off again. Every such toggle in that order damages the action flag. No timing or imported data is needed, but the order requirement limits exposure.
  - Note: Happens only when the action flag was added before the native flag. The damaged action then shows as off in the editor, and turning it on again restores it. This belongs under 'Wrong result on an ordinary path', which is how the refuter rated it.
- **`SCRIPTS2-D3-1`** · P1 (filed as P2) · confirmed (Astra) · refuter `W3-astra-3` · [TriggerV2List.svelte:3384](../../../../src/lib/SideBars/Scripts/TriggerV2List.svelte#L3384) · client/server
  - A Run Trigger effect saved with the editor's empty target (its default, or the offered "Unnamed Trigger" option) runs every manual trigger of the character and its modules, re-entering a manual caller
  - Trigger: Add a trigger with "+" (unnamed, manual). In trigger A add Control > Run Trigger; the select opens on "Unnamed Trigger" (target ""); Save. At runtime triggerSelected reads manualName "" as no name, so every manual trigger (e.g. a button's "Reset") runs, and a manual A recurses.
  - Refuter ran: probe: mounted editor → bounded runtime. Actor: Trigger editor user or card/module author.
  - Evidence: TriggerV2List.svelte:3384; triggers.ts:278,905
  - Preconditions: A trigger editor (or the author of an imported card or module) adds a Run Trigger effect and saves it without picking a named target. The empty target is the default (TriggerV2List.svelte:854), shown as 'Unnamed Trigger' when an unnamed trigger exists, and '+' creates unnamed triggers. From then on, each run of that effect runs every eligible manual trigger of the character and its modules, and a manual caller re-enters itself.
  - Note: The re-entry stops at the ten-level Run Trigger cap. The cap does not apply to a trigger with low-level access, and that case was not probed. The probes showed extra variable writes, not a destructive handler, and legacy triggers with conditions are still skipped.
- **`SETTINGS1-D1-2`** · P1 (filed as P2) · confirmed, narrower (Sol) · refuter `W4-sol-3` · [PromptDiffModal.svelte:556](../../../../src/lib/Others/PromptDiffModal.svelte#L556) · client
  - Prompt comparison ignores plain-item roles and drops cache items, so presets differing only there show as unchanged
  - Trigger: Copy a prompt preset, change one plain item's role System->User (or add a Cache item), enable prompt comparison and compare the two: the card reads Unchanged / no diff, and 'total 1 -> 1' with an extra cache item.
  - Refuter ran: probe. Actor: User comparing edited prompt presets.
  - Evidence: `PromptDiffModal.svelte:369`, `:556`, compare-button probe
  - Narrower: The narrowing is only about the finder's wording. Card view shows 'Unchanged' with zero counts, and hides the card when Only changes is on. The literal 'No changes' text appears only in Raw view with Only changes. Only a plain-role change and an added Cache item were probed.
  - Preconditions: The user has turned on prompt comparison and compares two presets that differ only in the role of a plain, jailbreak or CoT item, or in a Cache item. Every such comparison wrongly reports no change.
- **`SETTINGS1-D2-1`** · P1 (filed as P2) · confirmed (Sol) · refuter `W4-sol-3` · [MemorySettings.svelte:304](../../../../src/lib/Setting/Pages/MemorySettings.svelte#L304) · client
  - Structured Memory advanced writer number boxes store the clamped value of every keystroke and Svelte rewrites the box with it, so a typed value whose first digits are below the minimum is stored as another value
  - Trigger: Settings > Memory > Advanced writer settings: in older-turns max tokens (stored 6000) type 8000. '8' is stored as 500 and the box shows 500, the next digits give 5000, 50000, then 64000, and blur stores 64000. Max turns: typing 12 stores 20.
  - Refuter ran: probe. Actor: User typing in Structured Memory settings.
  - Evidence: `MemorySettings.svelte:304`, number entry probe
  - Preconditions: The user opens Settings > Memory > Advanced writer settings and types a new value digit by digit into one of the number boxes (older-turn tokens, older turns, relationship soft limit), and a leading part of the value falls outside the allowed range. A whole value entered in one event (for example pasted) is stored correctly.
- **`CHARS2-D1-1`** · P1 (filed as P2) · confirmed (Sol) · refuter `W4-sol-1` · [characters.ts:331](../../../../src/ts/characters.ts#L331) · client
  - "Hide Persona Name" HTML chat export masks the character's name in message bodies and leaves the persona's name in them
  - Trigger: Chat with persona 'Alice' where a reply says 'Good morning, Alice. Bob is here.' -> Export chat -> HTML File or HTML Embed -> 'Hide Persona Name'. Body exports as 'Good morning, Alice. ××× is here.': persona kept, character masked (also inside words/markup; an empty name garbles every body).
  - Refuter ran: probe. Actor: Owner using Hide Persona Name before sharing HTML.
  - Evidence: `characters.ts:319`, :331-333
  - Preconditions: The owner exports a chat as HTML File or HTML Embed with 'Hide Persona Name' chosen, and a message or greeting contains the persona's name (or text that matches the character's name). It happens on every such export.
  - Note: HTML File mode also embeds the whole chat as JSON (the .idat block at characters.ts:428). So the original text, persona name included, stays in the file even after the body masking is fixed.
- **`MEDIA-D1-1`** · P1 (filed as P2) · confirmed, narrower (Sol) · refuter `W4-sol-2` · [PlaygroundSubtitle.svelte:466](../../../../src/lib/Playground/PlaygroundSubtitle.svelte#L466) · client
  - Local Whisper gets device-rate PCM as if 16 kHz, unchunked: only the first \~10 s are transcribed, slowed \~3x, timestamps \~3x
  - Trigger: Playground > Subtitles, Type 'Whisper Local', run on any audio file (e.g. 60 s WAV) with a 48 kHz AudioContext: decodeAudio uses a default context, the 48 kHz mix is passed to the pipeline with no chunk_length_s, transformers.js treats it as 16 kHz and truncates to 480,000 samples.
  - Refuter ran: probe. Actor: Whisper Local user on a non-16 kHz context.
  - Evidence: `PlaygroundSubtitle.svelte:466`, `feature_extraction_whisper.js:58–67`
  - Narrower: Narrowed: the timestamps are stretched 3x (2.76x at 44.1 kHz) on every run, but the cut-off only applies to inputs longer than about 10 s. How well the model recognizes the slowed audio was not measured. The refuter adds that even at 16 kHz, an input over 30 s loses its end because the pipeline does not split it into chunks.
  - Preconditions: The user runs Playground > Subtitles with 'Whisper Local' on a device whose default AudioContext runs at 44.1 or 48 kHz, which is practically every device. The timestamps are wrong on every run. The audio is cut off only when the input is longer than about 10 s (48 kHz) or 10.9 s (44.1 kHz).
- **`MEDIA-D1-2`** · P1 (filed as P2) · confirmed (Sol) · refuter `W4-sol-2` · [PlaygroundSubtitle.svelte:322](../../../../src/lib/Playground/PlaygroundSubtitle.svelte#L322) · client
  - Video-to-MP3 conversion always declares 44.1 kHz for PCM decoded at the context rate, so Whisper cues drift
  - Trigger: Subtitles, Type 'Whisper', pick a stereo MP4 on a device with a 48 kHz AudioContext: 48 kHz PCM is encoded by Mp3Encoder(2, 44100, 128), OpenAI plays it 8.8% slower, and the VTT cues over the original video drift (\~53 s late at 10 min).
  - Refuter ran: probe. Actor: Whisper user with a 48 kHz stereo video decode.
  - Evidence: `PlaygroundSubtitle.svelte:307–340`, uploaded MP3 frame header
  - Preconditions: The user has an OpenAI key and runs Playground > Subtitles with 'Whisper' on a stereo video, on a device whose default AudioContext runs at 48 kHz. Every such run gets the stretched time base. A device whose context runs at 44.1 kHz has no mismatch.
  - Note: The measured part is that 48 kHz samples are uploaded under a 44.1 kHz MP3 header. The roughly 8.8% cue drift at OpenAI (about 53 s at 10 min) is inferred from that, not seen in a real request.

## Open items

- **Undecided (2).** `MCP-DG-1`: the internal file-system tools delete, overwrite and move files in the picked folder on the model's call with no confirmation of the application's own. App-level confirmation for destructive `internal:fs` tools was added on `2026-12-11` in `28f1415f1` (S5); whether the browser's grant for the picked folder counts as that consent, and whether Chrome asks again without a user gesture, stays in [manual-checks.md](../../../backlog/manual-checks.md). `MCP-DG-6`: a tool name listed by two MCP clients with different descriptors is sent twice, which is confirmed in the request body; whether Anthropic and Gemini then refuse the request needs one real request. Both are in the last section of [defects-p1-p2.md](static-audit-2026-12-10/defects-p1-p2.md).
- **Already recorded (12).** They are under "Not kept" in the lists, and three kinds hide behind the one verdict:
  - Duplicates of a kept finding of this run (6): `PERSIST1-D3-3` (covered by `PERSIST1-D2-2`), `PERSIST1-E2-1` (`SRVRES2A-E2-1`), `MEM2-E2-2` (`MEM2-D1-4`), `CBS2-D2-3` (`CBS2-E1-4`), `UI1-E3-2` (`CHATSTORE2-E3-1`), `CHARS2-D3-1` (`CHATSTORE2-D3-1`). The fix of the kept one has to cover them.
  - Recorded in a guide's limitations (2): `CHARS2-E1-6`, `DIAG2-DG-3`.
  - Recorded outside the backlog (4), so the triage should look at them again: `MEM1-D1-1` and `MEM1-DG-1` (decisions of an archived HypaV3 plan; the refuter's probe reproduces both), `SCRIPTS1-D1-2` (number 5 of the [2026-11-18 durable data-loss audit](durable-data-loss-2026-11-18.md) and a row of the [2026-12-02 static audit](static-audit-2026-12-02.md); still reproduces at this commit, Astra's probe, five cases), and `SM3-E2-1` (rated High; measured in the [2026-11-03 structured-memory measurement](../../measurements/server/structured-memory-2026-11-03.md) at 21 to 25 ms per hand-off at 1,000 turns).
- **Refuted by a verifier (12).** `CHATSTORE1-D1-1`, `GEN2-D1-3`, `LLM2-DG-3`, `LLM3-D1-4`, `MEDIA-E1-3`, `MEDIA-EG-2`, `PIPE1-D1-3`, `SM3-DG-1`, `SM4-EG-1`, `SM5-E3-1`, `SRVBACKUP-E3-1`, `UI1-D2-2`.
- **Critic gaps the gap round left open (14).** None is a finding.
  - Closed later (1): SCRIPTS2's regex-import lost update belonged to cut CHARS1 and was filed there in wave 4 as `CHARS1-D1-1`.
  - Answered by the data (1): GEN2 passed two efficiency hypotheses to other cuts. The card and message-list copies of the display `runTrigger` are `GEN3-E1-4` (Med, kept). That the Lua `writeChat` binding builds a write's operations up to three times (`bindings.ts:548-642`) was noted by SCRIPTS1's second round as a constant factor on rare Lua chat setters and not filed.
  - Source not read (1): CBS2 did not read the rules of markdown-it 15.0.3 one by one.
  - Need a device, a browser, a live provider or a probe the finders' brief did not allow (11). They are candidates for the manual-check list:
    - SRVRES1: `readMetaFields` applies `json_quote` to a top-level REAL. Whether SQLite renders it with only 15 significant digits needs a `node:sqlite` probe.
    - MCP: whether Chrome grants or refuses the implicit write-permission request of `createWritable` and `removeEntry` when no user gesture is active (the same check `MCP-DG-1` needs).
    - GEN3: a `v2Impersonate` loop followed by the `structuredClone` in `applyTriggerChat` (`chatResult.ts:91`) of about 50,000 rows that share one 2^28-character string. Whether that ends in a catchable error or the process is killed depends on the host's memory.
    - HOST: whether Chromium sends Network Error Logging reports for `wss:` handshakes, whose URL carries the token.
    - LLM1: the Mistral branch replays a remembered tool exchange with no `tool_call_id` and no `tool_calls`. The provider's refusal needs one live request.
    - CBS2: whether chat CSS scoping contains every rule beyond `@import` (compare the scoped output with the browser's own CSS parse).
    - CBS2: whether Chromium or Firefox autoplays a cloned media element that the partial-edit code never connects to the page.
    - SHELL: `navigator.storage.persist()` at standalone boot has no bound (`bootstrap.ts:133-142`); what an installed Firefox app does with a dismissed prompt is device behavior.
    - SHELL: whether iOS sends `touchcancel` when a native drag lifts, which decides whether the drag polyfill can drop twice.
    - MEDIA: whether WebKit starts an `AudioContext` created outside a user gesture as suspended (automatic speech would then be silent).
    - MEDIA: whether Firefox and Safari play the Whisper-mode preview that is labelled `data:audio/wav` (`PlaygroundSubtitle.svelte:404`).

## Owner decisions (2026-12-11)

Following triage of the judgment-call items in this audit on `2026-12-11`, the owner recorded dispositions for 34 IDs across security/permission policies, approved fixes/removals, and accepted keep-as-is items.

### Security and permission policies (4)

Status: All 4 implemented on 2026-12-11 (Phase 1 security remediation).

| ID             | Disposition                                                     | Agreed scope and rationale                                                                                                                                                                                                                                                                 |
| -------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `PLUGINA-D1-1` | **Block cross-plugin access** (`155a9c0d8`)                     | Restrict both legacy `getArg` and `setArg` to the calling plugin's own keys; block cross-plugin reads and writes. (Distinct from RisuNest item 11 in [open-decisions.md](../../../backlog/open-decisions.md), which covers `pluginStorage`/`safeLocalStorage` isolation and remains open.) |
| `PLUGINA-DG-2` | **Block + prompt by default, opt-in toggle** (`9dd3a260b`)      | Block loopback, private-network, and cloud-metadata destinations for plugin `risuFetch` requests and require per-host permission prompts by default; add an opt-in toggle to allow restricted destinations when explicitly desired.                                                        |
| `MCP-DG-1`     | **Add app confirmation for destructive fs tools** (`28f1415f1`) | Require an application-level confirmation prompt for destructive `internal:fs` operations (delete, overwrite, move); keep the Chrome no-user-gesture permission check in [manual-checks.md](../../../backlog/manual-checks.md).                                                            |
| `MCP-D1-5`     | **Forbid via MCP** (`28f1415f1`)                                | Disallow changing a module's `lowLevelAccess` through `risu-set-module-info` (UI-only change).                                                                                                                                                                                             |

### Approved for fix or removal (20)

| ID                       | Disposition                                 | Agreed scope and rationale                                                                                                                                                                                                      |
| ------------------------ | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SCRIPTS1-D1-2`          | **Fix (Phase 2 P1)**                        | Apply `withChatReadView` to button and form Lua runs (`commandRunner.ts`).                                                                                                                                                      |
| `GLOBALAPI-E2-2`         | **Remove (Phase 3)**                        | Remove the broken `Log` tab from the generation-info dialog (`AlertComp.svelte`).                                                                                                                                               |
| `LOREOOC-EG-1`           | **Remove UI (Phase 3)**                     | Remove the `LoreBook+` checkbox, UI guards, and locale strings; keep persisted card/snapshot field compatibility.                                                                                                               |
| `LOREOOC-EG-2`           | **Auto-upgrade + remove UI (Phase 3)**      | Run `upgradeLorebook` on chat-local and module imports to convert `activationPercent` to `@@probability`, and remove the dead `Probability` UI input.                                                                           |
| `CBS1-E1-7`              | **Remove duplicate (Phase 3)**              | Remove the shadowed first `{{time}}` registration and duplicate Playground docs entry; sync `cbs-parity` tests and guide.                                                                                                       |
| `LLM2-E1-8`              | **Remove UI toggles (Phase 3)**             | Remove `hasCache` (5) and `poolSupported` (11) toggles from custom-flag editors; preserve numeric flag constants for persisted data compatibility (D5).                                                                         |
| `PERSIST1-EG-1`          | **Remove dead UI controls (Phase 3)**       | Remove the 3 non-functional Ooba editor controls (`Top A`, `Skip Special Tokens`, `Use Name Prefix`); retain upstream preset compatibility for the 14 unread leaves (or stop injecting defaults only).                          |
| `GEN3-E1-5`              | **Remove (Phase 3)**                        | Remove server emission, storage, and attach replay of the `preset` generation event and the client no-op handler; update affected tests.                                                                                        |
| `GEN3-E3-5`              | **Remove (Phase 3)**                        | Relax `GenerationContext.mode` from required, then remove it from writers and the `/api/generations` parser.                                                                                                                    |
| `LLM2-E1-6`              | **Remove (Phase 3)**                        | Remove client `LlmRequestBody.dynamicModel` hint transmission and server route validation/copy (rely solely on server-side `dynamicModelFor` id resolution).                                                                    |
| `LLM2-E2-4`              | **Remove (Phase 3)**                        | Remove `useEmotion` from `RequestArgs`, `REQUEST_ARG_KEYS`, and the `/api/llm/request` strict allowlist.                                                                                                                        |
| `SRVBACKUP-E2-4`         | **Remove key-list mode (Phase 3)**          | Remove `partial: string[]` support on `POST /api/backups/export` and accept only `partial: boolean`.                                                                                                                            |
| `ASSETS-E1-7`            | **Remove (Phase 3)**                        | Remove the unread asset-lifecycle `runs` ledger writes and table.                                                                                                                                                               |
| `SM4-E1-4`               | **Remove (Phase 3)**                        | Remove the empty `MEMORY_CHARACTER_SLOT_BUDGETS` constant, unreachable TS/SQL branches, and pinning test.                                                                                                                       |
| `SM4-E3-1`               | **Trim merge remap (Phase 3)**              | Keep `restore.ts` acceptance of legacy `MemoryEvent.speakerId` for old chat files, but remove the dead `pages.ts` merge remap.                                                                                                  |
| `MEM1-E2-3`, `MEM2-E2-3` | **Replace with explicit error (Phase 4)**   | Remove mappings to retired OpenAI `text-curie-001` / `text-davinci-003` in HypaV2 and SupaMemory and return an explicit unsupported/migration error while keeping stored/imported settings safe to load.                        |
| `MEM1-D1-1`, `MEM1-DG-1` | **Align UI, guide, and behavior (Phase 4)** | Keep local (WebLLM) summarization unsupported on server paths, but disable/guard `Similarity Correction` and gap `'Generate'` for local summarization models, prevent the repeated gap prompt loop, and align UI/guide wording. |
| `SM3-E2-1`               | **Optimize (Phase 4)**                      | Include Structured Memory writer event-body scan optimization in the Phase 4 Structured Memory batch.                                                                                                                           |

### Keep as-is / accepted (10)

| ID                     | Disposition | Agreed scope and rationale                                                                                                                                                    |
| ---------------------- | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SHELL-E1-2`           | **Keep**    | Intentional Easter-egg / joke hotkeys (`toggleVoice`, `webcam`; keeping `Ctrl+W` bound prevents closing the browser tab when no handler runs).                                |
| `DIAG1-E2-3`           | **Keep**    | Respect frozen v1 diagnostic report format (`jobLink.terminal`); revisit only in v2.                                                                                          |
| `SRVRES1-E2-3`         | **Keep**    | Preserve `chatCheckpoints.chatRevision` NOT NULL snapshot layout compatibility (optionally clean stale values on restore).                                                    |
| `ASSETS-E2-4`          | **Keep**    | Zero runtime cost; removing `sweep` `dryRun: true` offers little gain against rewriting 7 server tests.                                                                       |
| `ASSETS-E2-5`          | **Keep**    | Verifier-recommended keep (`unreferenced.bytes`, `snapshotIndexed.indexedAt`); SQLite skips identical-byte overwrites and dropping NOT NULL columns costs more than it saves. |
| `PERSIST1-E1-3`        | **Keep**    | Preserve `llmSecrets.vertexAccessToken` / `vertexAccessTokenExpires` passthrough for upstream export-with-secrets round-trips.                                                |
| `PERSIST1-E3-1`        | **Keep**    | Keep `character.backgroundCSS` as-is.                                                                                                                                         |
| `PERSIST1-EG-2`        | **Keep**    | Keep `hordeConfig.model`/`softPrompt` and `sdConfig.script_name` for upstream export compatibility (optionally stop forcing defaults only).                                   |
| `SM1-E2-3`, `SM1-E3-2` | **Keep**    | Retain `MemoryEvent.repeatCount`, event/fact `axes`, and fact `grade` storage for Markdown package exports, debugging, and future inspection UI.                              |

### Phase 1 remediation status (2026-12-11)

All 9 Security-boundary P1 defects and the 2 owner-decided MCP security items (`MCP-DG-1`, `MCP-D1-5`) — 11 items total — were resolved on `dev`:

| ID              | Slice | Commit      | Resolution                                                                                                                                      |
| --------------- | :---: | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `LLM2-D1-1`     |  S1   | `933a78f90` | Fail closed before credential resolution when `xcustom:::` is missing or lacks a non-empty URL                                                  |
| `LLM2-D2-1`     |  S1   | `933a78f90` | Classify `pluginmodel:::` as `LLMFormat.Plugin` across tab and job lookups; refuse unloaded plugins locally on tab without hitting OpenAI       |
| `LLM2-D3-1`     |  S1   | `933a78f90` | Honor `arg.customURL` across NovelAI, Horde, Ooba, Kobold, and non-cloud Ollama adapters                                                        |
| `CBS2-D1-1`     |  S2   | `a4e31a64f` | Preserve foreign (SVG/MathML) `<style>` namespaces via `createElementNS` and keep foreign `<style>` inline in `trimMarkdownSharingStyles`       |
| `ASSETS-DG-1`   |  S2   | `a4e31a64f` | Reject `.svg` in `/api/assets/preview/*`, skip SVG fetches in `StorageAssetPreview.svelte`, and block active XML MIMEs before `createObjectURL` |
| `PLUGINA-D1-1`  |  S3   | `155a9c0d8` | Scope legacy `getArg`/`setArg` strictly to `identity.name` and warn/ignore cross-plugin access                                                  |
| `PERSIST1-DG-1` |  S3   | `155a9c0d8` | Wrap `PERMISSIONS_IMPORTED_KEY` `localStorage.setItem` in `try/catch` so legacy IndexedDB permission cleanup runs even under quota errors       |
| `CHARS2-D2-2`   |  S4   | `e41433811` | Gate `applyModule` trigger copy behind `alertConfirm` when elevating `!module.lowLevelAccess` onto `lowLevelAccess` characters                  |
| `MCP-DG-1`      |  S5   | `28f1415f1` | Require app confirmation on destructive `internal:fs` delete, move, and overwrite operations                                                    |
| `MCP-D1-5`      |  S5   | `28f1415f1` | Remove `lowLevelAccess` from `risu-set-module-info` schema and reject payloads attempting to modify it                                          |
| `PLUGINA-DG-2`  |  S6   | `9dd3a260b` | Add SSRF DNS/redirect guard to `/proxy2`, per-host plugin fetch consent, and server-owned `pluginPermissions.allowPrivateNetwork` toggle        |

### Phase 2 remediation status (2026-12-11)

All 19 Data-loss/corruption P1 defects, owner-approved `SCRIPTS1-D1-2`, companion P3 `CBS2-D1-4`, and 3 coupled sibling fixes were resolved on `dev`:

| ID                | Slice | Commit      | Resolution                                                                                                                                                                                         |
| ----------------- | :---: | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `HOST-D1-1`       |  S1   | `dbd6e1c3d` | Keep trashed chats in `chatOrders` across `dataHealth.ts` scans and `repair_chat_orders`                                                                                                           |
| `SRVBACKUP-DG-1`  |  S1   | `dbd6e1c3d` | Replay unfinished `chatRerollAttempts` journals in `walkChatSnapshot` and scan `chatRerollAttempts.payload` in `exportScrub/worker.ts` (coupled sibling)                                           |
| `SCRIPTS1-D1-2`   |  S2   | `95ef489a1` | Route button and form Lua triggers through `setup.runLua` (`withChatReadView`) and fail closed in `setFullChatMain` without a read view                                                            |
| `LLM1-D2-2`       |  S3   | `b0c5b5551` | Convert Claude and buffered OpenAI Responses (coupled sibling) tool follow-ups to bounded iterative retries with `noRetry: true` on exhaustion, permanent error, or abort                          |
| `SM2-D2-4`        |  S4   | `e0abdbfa7` | Drop legacy `relationships` section and legacy history in `withMarkedSections` whenever structured relationships exist while protecting locked legacy sections and `note` pages                    |
| `SM2-D3-1`        |  S4   | `e0abdbfa7` | Refuse `mergedPages` in either direction with `MemoryPageToolRefusal("invalid")` when a locked legacy section collides with a slot holding structured entries                                      |
| `SM2-D3-2`        |  S4   | `e0abdbfa7` | Include retained relationship `target.pageId` targets in `rebuildSeed` `namedPages` so unmarked targets survive rebuild                                                                            |
| `PERSIST2-DG-4`   |  S5   | `6ce211e91` | Capture click-time `recordValueIdentity` before delete dialogs and verify it in `LoreBookList.removeEntry` before mutating or cascading child links                                                |
| `LOREOOC-D2-1`    |  S5   | `6ce211e91` | Gate `LoreBookSetting` auto-open and `LoreOverrideList` orphan rendering/`resolveOrphan` on settled snapshot state with localized loading/failed/missing notices                                   |
| `LOREOOC-D2-3`    |  S5   | `6ce211e91` | Add synchronous `chatFollowsHead` in `characterVersions.svelte.ts` and skip head-lore delete cascades and fences on pinned chats                                                                   |
| `UI2-D1-1`        |  S6   | `7f4fc2f5f` | Resync `MultiLangInput` on `value` and `popupEditorContext` changes, promoting plain `xx` without mutating `value` and resetting `addingLang`                                                      |
| `UI2-D1-2`        |  S6   | `7f4fc2f5f` | Remove mount-time and tab-click writes in `MultiLangInput` and serialize empty editors to `""`                                                                                                     |
| `UI2-D2-1`        |  S6   | `7f4fc2f5f` | Fix `parseMultilangString` empty sections/separator newlines/prototype key guard and `encodeMultilangString` `xx` loop skip; omit empty sections on serialize                                      |
| `UI2-D2-2`        |  S6   | `7f4fc2f5f` | Filter existing languages out of `MultiLangInput`'s `"+"` picker with `!Object.hasOwn` and refuse overwriting existing entries                                                                     |
| `CHATSTORE2-D1-1` |  S7   | `b3b6ea5de` | Commit `noteWindow` atomically in `installRead`, emit `onMessagesRemoved` on authoritative deletions/full-to-tail projections, and retain editor drafts across partial window shifts and evictions |
| `CBS2-D3-2`       |  S8   | `820b20af6` | Constrain `partialEdit.ts` Stage 2 anchor pairing by span bound, blank-line guard, linear-time interior similarity/CBS precision, `< 0.95` confidence, and overlap deduplication                   |
| `CBS2-D1-4`       |  S8   | `820b20af6` | (Companion P3) Clamp `partialEdit.ts` Stage 3 fuzzy cutoff with `maxDist = Math.min(CUTOFF, threshold)` and gate on `d <= maxDist`                                                                 |
| `MCP-D1-2`        |  S9   | `ce7a1eea6` | Detect and refuse same-entry `fs_move_file` and `fs_copy_file` non-destructively via three-tier `isSameFileEntry` before and after confirmation                                                    |
| `CHARS1-D1-1`     |  S9   | `ce7a1eea6` | Import via `importRegex([])`, no-op on cancel in `CharConfig.svelte` and `RegexList.svelte` (coupled sibling), re-resolve non-trashed character / identity, and append to current scripts          |
| `SCRIPTS2-D1-2`   |  S9   | `ce7a1eea6` | Guard `TriggerV2List` `deleteEffect`/`copyEffect`/`pasteEffect` against `v2EndIndent`/`v2Header` markers while preserving valid pastes onto `v2EndIndent` and clamping `selectedEffectIndex`       |
| `SETTINGS2-D1-2`  |  S9   | `ce7a1eea6` | Narrow `PromptDataItem` role/type guards and preserve/normalize `text`, `role` (`"assistant"` → `"bot"`, cache `"all"` → `"system"`), and `type2` across `plain`/`jailbreak`/`cot` switches        |

## Phase 3 and selected Phase 4 remediation (2026-12-12)

All 11 remaining P1 findings and the 14 approved Phase 3 removals were addressed on `dev`. The work also covered selected Phase 4 items and related defects. The table tracks 46 IDs, including overlapping reports and the three earlier records `MEM1-D1-1`, `MEM1-DG-1` and `SM3-E2-1` outside the original counts.

The writer comparison used a scratch SQLite store with 1,000 active events, 1 KiB summaries, two citations per event, 500 runs and no repair marks. Alternating the two implementations after five warm-ups gave a median of 79.63 ms before and 16.93 ms after over 31 samples each. Two all-kind listings and 2,000 individual event reads became one ordered scan. This measures the planning read only. Historical window and post-write gap checks remain separate.

| ID                                                                                        | Commit                                | Resolution                                                                                                                          |
| ----------------------------------------------------------------------------------------- | ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `CHARS2-D1-1`                                                                             | `88e90730c`, `3043360e1`              | Mask the persona in text, alt and title. Hidden-name HTML files omit the raw chat and cannot be imported again.                     |
| `MCP-D2-1`                                                                                | `26b3b06ff`                           | Return paths relative to the picked directory for subfolder searches and duplicate checks.                                          |
| `MCP-DG-3`                                                                                | `781808b02`                           | Replace GraphMem entries by exact name and read the last value of older duplicates.                                                 |
| `SCRIPTS2-D3-1`, `SCRIPTS2-D1-1`                                                          | `834a88c7e`                           | Refuse nameless Run Trigger effects and preserve If/Else pairing on paste and insert.                                               |
| `SCRIPTS2-D1-3`                                                                           | `fdf30ab98`                           | Toggle native regex flags without changing action tokens.                                                                           |
| `SM5-D2-1`                                                                                | `c63adcd35`, `5ba7c6ee9`              | Refresh page facts after loading the saved revision, including the first fact.                                                      |
| `SETTINGS1-D2-1`                                                                          | `9afeded42`                           | Let the user finish typing advanced writer values before applying bounds.                                                           |
| `SETTINGS1-D1-2`, `SETTINGS1-D1-1`                                                        | `128288cb5`                           | Compare roles and cache items, handle missing templates and follow the selected presets by ID.                                      |
| `MEDIA-D1-1`, `MEDIA-D1-2`, `MEDIA-D1-8`, `MEDIA-E1-9`                                    | `aac1980d9`                           | Decode local Whisper input at 16 kHz and transcribe in overlapping windows. Encode mono and stereo video audio at the decoded rate. |
| `SRVBACKUP-D1-1`, `SRVBACKUP-E2-4`                                                        | `8168c63f2`, `c1fdf8bf7`              | Fail interrupted archive downloads and retire the key-list export mode.                                                             |
| `HISTORY-D1-1`, `HISTORY-D1-2`, `HISTORY-D2-1`                                            | `ef12e739c`                           | Accept earlier history manifests without facts and align the format descriptions.                                                   |
| `LOREOOC-EG-1`, `LOREOOC-EG-2`, `LOREOOC-DG-1`, `CHARS1-D1-2`, `PIPE2-D1-1`, `PIPE2-D2-1` | `8955ccd13`, `2a6c56b32`, `908850d21` | Retire the LoreBook+ and Probability controls. Check incoming fields and convert only legacy lorebook entries.                      |
| `CBS1-E1-7`                                                                               | `8890e20c9`                           | Keep the effective time registration and one Playground entry.                                                                      |
| `GLOBALAPI-E2-2`                                                                          | `10091607a`                           | Remove the unusable Log tab from generation information.                                                                            |
| `GEN3-E1-5`, `GEN3-E3-5`                                                                  | `b60eef7c8`, `1e35a30a6`, `d9e8649c7` | Retire preset events and the unused generation context mode.                                                                        |
| `LLM2-E1-6`, `LLM2-E2-4`                                                                  | `134eeab6b`                           | Remove the dynamic model hint and the unused `useEmotion` argument.                                                                 |
| `LLM2-E1-8`, `PERSIST1-EG-1`                                                              | `a96873f57`                           | Remove the unused model flag and Ooba controls while preserving stored settings.                                                    |
| `ASSETS-E1-7`                                                                             | `9c221f0d6`                           | Remove the unused asset scan runs table and its writes.                                                                             |
| `SM4-E1-4`, `SM4-E3-1`                                                                    | `066a995b4`                           | Remove empty section budget overrides and the obsolete speaker remap. Keep legacy imports readable.                                 |
| `MCP-D2-3`, `LLM3-DG-1`                                                                   | `54f56ec85`                           | Limit `runLLM` to one active call in a tab request and propagate cancellation to child calls.                                       |
| `MEM1-D1-1`, `MEM1-DG-1`                                                                  | `38174c1b5`                           | Disable unavailable correction and gap generation for local summarization and avoid repeated gap prompts.                           |
| `LIVE-D2-1`, `LIVE-DG-2`                                                                  | `97e1cb225`, `10b2a1b29`              | Retain both replies when trimming and refuse a switch that cannot be undone. Keep the preceding reply across a branch marker.       |
| `MEM1-E2-3`, `MEM2-E2-3`                                                                  | `a15c7e076`                           | Report unsupported legacy summarization models without sending requests to retired models.                                          |
| `SM3-E2-1`, `SM2-E2-3`                                                                    | `6e54094eb`                           | Use one ordered event scan for citations and pending repairs in writer planning, Record now and its preview.                        |

## Additional P2 remediation (2026-12-12)

This follow-up covers 54 P2 IDs. The following batch covers the other 91 P2 IDs from the original list. Counts refer to IDs because one fix can address several findings. In particular, `CHARS1-D3-1` and `GLOBALAPI-D3-1` describe the same version-selection dialog.

| ID                                                                     | Commit                                | Resolution                                                                                                                                                          |
| ---------------------------------------------------------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MEM2-D1-1`, `MEM2-D1-2`, `MEM2-DG-1`                                  | `0cad53e48`                           | Advance oversized summary chunks to a valid cursor or stop safely. Strip provider reasoning from new summaries.                                                     |
| `SM2-D1-2`, `SM2-D2-1`, `SM2-D2-2`                                     | `664b3a65c`, `877244739`              | Block obsolete reverts, including on redirected links. Retain relationship locks when merging.                                                                      |
| `SM2-D1-1`                                                             | `0ce1e1ac4`                           | Keep a page trashed after a confirmed retraction during a backfill or rebuild.                                                                                      |
| `SETTINGS2-D1-1`, `SETTINGS2-D2-1`, `SETTINGS2-D3-1`, `SETTINGS2-DG-1` | `b1d099036`                           | Do not overwrite unavailable saved values when a settings page opens.                                                                                               |
| `LOREOOC-D1-1`, `LOREOOC-D2-2`, `LOREOOC-D3-1`, `LOREOOC-DG-2`         | `8fe2a53dc`, `e5eaac2d8`              | Load the intended chat for override changes, respect pinned versions, preserve child links and retain recursive scanning.                                           |
| `CHARS1-D2-1`, `SCRIPTS2-D1-4`                                         | `a79a29847`                           | Check regex files before applying them and keep legacy rows editable.                                                                                               |
| `LLM1-D1-4`, `LLM1-D3-2`, `LLM1-D3-3`, `LLM1-D2-3`, `LLM1-D3-1`        | `df20fba22`, `6497667a1`, `cbf901107` | Extract nested and wrapped JSON, apply extraction once to Responses snapshots, and bypass Claude batching for buffered callers. Claude HTTP streaming is unchanged. |
| `CHARS2-D1-4`, `CHARS2-D2-1`                                           | `b221c4ae8`                           | Keep imported names and creator notes usable in the catalog.                                                                                                        |
| `PIPE2-D1-2`, `GLOBALAPI-D2-1`                                         | `4d13afcf5`, `9bc28b947`              | Handle uppercase attachment extensions and accept translation-cache JSON files.                                                                                     |
| `MCP-D1-4`                                                             | `fc60e5842`                           | Read large images without spreading the whole file into a function call.                                                                                            |
| `MEDIA-D1-3`                                                           | `d365966ce`                           | Recover the local embedding model after a failed load.                                                                                                              |
| `SRVRES1-D2-1`                                                         | `eac3188c6`                           | Ask before omitting missing lore overrides on restore. Recheck the revision and affected entries on confirmation.                                                   |
| `TRANSL-D1-1`, `TRANSL-D2-1`, `TRANSL-D1-2`                            | `bee55eab0`, `85c59812f`              | Translate exports using the intended chat and preserve the selected translation direction.                                                                          |
| `CHARS1-D3-1`, `GLOBALAPI-D3-1`                                        | `6ef4408ca`, `858fd7f92`              | Keep version labels and option text separate from selection indices.                                                                                                |
| `PIPE1-D3-1`                                                           | `8955ccd13`, `2c02ff107`              | Reject primary and secondary keys of the wrong type on native module import. The earlier import fix covers both. The follow-up adds a secondary key regression.     |
| `MEM1-D1-2`, `MEM1-D2-1`                                               | `8fac78551`, `7e55d00db`              | Keep HypaV3 queues and coverage progressing for imported limits and orphaned summaries.                                                                             |
| `PLUGINA-D1-2`, `PLUGINA-D1-3`, `PLUGINA-D3-1`                         | `f54149699`                           | Handle absent plugin arguments, preserve integer options and refuse invalid unload callbacks.                                                                       |
| `PERSIST2-DG-1`, `SETTINGS1-D1-3`                                      | `7eab41c3c`, `c82239f5a`              | Read the intended prompt order and validate bias files before applying changes.                                                                                     |
| `LLM2-D1-4`, `LLM2-D2-2`                                               | `1be2c0ef2`, `d971f895d`, `4e5be02a8` | Insert system text literally and omit disabled sampling parameters. Respect a model’s reasoning minimum without rewriting the preset.                               |
| `PERSIST2-D1-1`                                                        | `fc8911a27`                           | Bound version snapshot reads and release stalled requests.                                                                                                          |
| `TRANSL-DG-1`, `TRANSL-DG-2`                                           | `17ae7d03c`                           | Keep source and target in the right order for Playground and speech translation.                                                                                    |
| `SCREEN-D2-1`, `SCREEN-DG-1`                                           | `f73249525`, `70205ba1b`, `20ea858f8` | Verify draft estimates at the held revision and hide them until refresh after a stale save. Cancel pending draft sends when their composer closes.                  |
| `UI1-D1-1`, `UI1-D3-1`                                                 | `3cd876a26`, `6bf28d047`              | Keep suggestions through metadata changes and resume them on return. Reject late results after chat replacement.                                                    |
| `GEN1-DG-1`                                                            | `ac2bef8ef`, `1774b72cb`              | Roll back a forced reroll before releasing the job lock. Restore hand-edited translations, including stale ones, from the matching journal.                         |
| `LLM2-D1-3`                                                            | `42eb151be`                           | Convert structured NovelList failures to text so a failed request closes and history records the result.                                                            |
| `LLM2-D3-2`                                                            | `f2ad805b4`                           | Keep cumulative OobaLegacy reply text intact for server jobs while preserving the tab stream format.                                                                |

## Remaining P2 remediation (2026-12-12)

The 91 P2 records outstanding after the previous batch are covered below. Each row groups related changes. Counts track audit IDs, including reports that describe the same behavior. Device and live-provider checks stay on the [manual list](../../../backlog/manual-checks.md).

| ID                                                      | Commit                                | Resolution                                                                                                                                    |
| ------------------------------------------------------- | ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `CHARS1-DG-2`, `CHARS1-DG-1`                            | `b317a22cc`, `89a584f46`, `efd704901` | Check converted modules before adding them. Bound lists before parsing and keep exported modules within the reader limits.                    |
| `PIPE1-DG-3`                                            | `591d6a730`                           | Preserve greetings and notes while alternating turns for Llama2 and Gemma.                                                                    |
| `CHARS1-D1-3`                                           | `7c832acfe`                           | Allow sticker uploads only on the editable head. Recheck the target after picking and saving a file.                                          |
| `PERSIST2-DG-3`                                         | `c28228f09`, `26ccd6e88`              | Apply matching limits to prompt preset imports and exports (17 MiB on disk and 16 MiB expanded). Consume the import fragment before decoding. |
| `PLUGINA-DG-1`, `PLUGINB-D1-1`                          | `dfa47ce71`, `494a57431`              | Return complete chat records to plugins across window changes. Separate plugin and channel names in IPC lookups.                              |
| `MCP-D1-3`, `MCP-D2-2`                                  | `7ea854298`                           | Pass PDF page images as base64. Convert other supported image formats or return a text result.                                                |
| `MCP-D1-1`, `MCP-D3-1`, `MCP-DG-4`                      | `d19da2a21`                           | Bound login retries, recognize method refusals and share an in-progress reconnect among callers.                                              |
| `PLUGINB-D2-1`, `PLUGINB-D3-1`                          | `55b7bfce3`                           | Apply all custom keys under one observed revision. Require that revision to change reserved dictionaries through database setters.            |
| `GEN1-D1-1`, `GEN1-D3-1`, `LIVE-D1-1`                   | `0b55b6e61`, `7717b367b`              | Budget progress separately from a large chat recovery write. Handle disconnects during a job or feed upgrade.                                 |
| `GEN2-D1-1`, `GEN3-D3-1`                                | `6da6ab5c1`                           | Carry the existing nesting limit across command and native trigger calls. Leave sibling depth independent.                                    |
| `SCRIPTS1-D1-1`, `SCRIPTS1-D2-1`                        | `7b26355f9`, `f74b8bd85`, `d325492f2` | Normalize full-chat rows and stop unfinished calls after a successful return without cancelling the next handler.                             |
| `GEN3-D1-2`, `SM1-DG-1`                                 | `9352b310d`, `946726e54`              | Scan the reply suffix once per snapshot and stop the sentence check at the summary title limit.                                               |
| `GEN3-D1-1`, `GEN3-D2-1`, `GEN3-D3-2`, `GEN3-DG-1`      | `6b751ff37`, `f8978d0cf`              | Check array, variable, split and lorebook sizes before an effect grows its result.                                                            |
| `SCRIPTS1-D3-1`, `SCRIPTS1-DG-1`                        | `ef79d7c0f`                           | Keep script-level rejections and refused inputs separate from worker failures.                                                                |
| `SCRIPTS2-D2-1`, `SCRIPTS2-D2-2`                        | `757aff293`                           | Check trigger rows and indentation on import. Keep invalid stored rows removable.                                                             |
| `CBS1-D3-1`, `CBS1-DG-1`                                | `dd33a6f27`, `ff7eca02f`              | Stop automatic retries for a target that exceeded its own CBS or effect limit. Preserve retries for shared limits.                            |
| `CBS1-D1-1`, `CBS1-D2-1`, `CBS1-D2-2`                   | `5ddcbf6df`                           | Charge array growth before assignment and format typed element results for the text evaluator.                                                |
| `UI1-DG-3`, `CBS2-DG-1`                                 | `b156f324e`                           | Keep the displayed background mounted while resolving a same-chat update.                                                                     |
| `TRANSCRIPT-D1-1`, `TRANSCRIPT-D3-2`, `TRANSCRIPT-DG-5` | `d48cfcfd2`                           | Start a promised clipboard write from the click. Bound preparation and support cancellation.                                                  |
| `TRANSCRIPT-D3-1`, `TRANSCRIPT-DG-4`                    | `a65f8e0d2`, `5157dc537`, `344901ba6` | Load the branch point before folding the source. Keep only summary cursors that the branch can reach.                                         |
| `TRANSCRIPT-DG-1`                                       | `804f6f692`                           | Keep template markup and conditional table rows. Insert custom GUI values as text and leave static CSS to the template.                       |
| `CBS2-D1-2`, `CBS2-D2-1`                                | `413161239`                           | Scan style, thought and code markers without repeatedly traversing unfinished spans.                                                          |
| `CBS2-D2-2`, `CBS2-D3-1`                                | `356c0076f`                           | Check names for exact and fuzzy asset lookups and allow ordinary names that match prototype keys.                                             |
| `CBS2-D3-3`, `CBS2-DG-2`                                | `1378fae57`                           | Scan inline declarations and check stylesheet directives before CSS parsing.                                                                  |
| `CBS2-DG-3`                                             | `ecf2aea4d`                           | Limit math rendering work and preserve the source text when a formula exceeds the budget.                                                     |
| `SM2-DG-2`, `SM2-DG-3`                                  | `f771aa7b7`                           | Index matches during page merges and rebuilds while preserving first-match order.                                                             |
| `SM2-DG-1`, `SM2-DG-4`                                  | `895f3d030`, `5a2323793`              | Prepare bounded mention hints once per batch. List the newest 40 unresolved threads in patch prompts.                                         |
| `SM4-DG-1`                                              | `59b7a851d`                           | Bound runtime screening and new imports. Retain older lists in storage and show their limits in the editor.                                   |
| `SM4-D1-1`, `PIPE1-D1-1`                                | `743c17ceb`                           | Withhold old health reports and thread reminders while viewing a detached window. Restore them on return to the tail.                         |
| `SM5-DG-1`                                              | `b8e8b7ebd`                           | Keep the relationship graph mounted across refreshes in the same chat.                                                                        |
| `MEM1-D1-3`                                             | `97ee57998`                           | Read the current chat once per settled summary window and keep prefix verification across writes.                                             |
| `MEDIA-DG-1`, `SETTINGS1-DG-1`                          | `79001c574`, `9e759fba1`              | Retain one recently used oversized model. Use WASM when WebGPU is absent without changing the saved device choice.                            |
| `PERSIST1-D3-1`                                         | `bf69ad326`                           | Isolate refused legacy inlays, keep unverified originals and continue with later files.                                                       |
| `SHELL-DG-1`                                            | `42f7388ed`                           | Keep enabled diagnostics and plugin logs in production builds while retaining the dependency log policy.                                      |
| `LLM1-D2-1`, `LLM1-DG-1`, `LLM1-DG-2`                   | `17735e8fb`                           | Handle local tool failures, apply body edits before signing and replay tool history only when supported.                                      |
| `LLM1-D1-1`, `LLM1-D1-2`, `LLM1-D1-3`, `LLM1-DG-3`      | `86590fbe6`, `dac32c4f6`              | Adapt tool history to the selected model, answer empty tool calls and preserve literal tags. Refuse an unsupported media-only turn.           |
| `LLM2-D1-2`, `LLM3-D2-1`                                | `732d7a04f`, `354628560`              | Retry eligible transport failures before tool execution and accept tools without descriptions from the tab.                                   |
| `SETTINGS1-DG-2`, `LLM3-D1-1`                           | `c0f1cf805`, `6bcf6d225`              | Keep image settings usable with malformed Vibe records and allow disabling an unavailable subscription endpoint.                              |
| `TRANSL-D3-1`, `TRANSL-D3-2`                            | `e5eaae3b0`                           | Scan unfinished reasoning tags and translation slots once.                                                                                    |
| `PIPE2-DG-3`                                            | `2fefc9207`                           | Apply a shared TXT retrieval budget per selection before embedding and report skipped files.                                                  |
| `TRANSL-DG-3`                                           | `a137aa887`                           | Preserve tables, disclosures and other multiline blocks when pairing translations.                                                            |
| `TRANSL-DG-5`                                           | `db83647f3`                           | Share two stored translation slots per tab and recheck the queued source, binding and manual edits.                                           |
| `SRVRES2A-D3-1`, `BACKUPHUB-DG-2`                       | `7b3c3e06c`, `dd759af21`              | Index speech credential lookups and refuse shared references in legacy MessagePack saves.                                                     |
| `SRVRES2A-DG-1`, `HISTORY-D3-1`                         | `c347da884`, `c7e84314b`              | Validate native snapshot and history layouts before running full integrity checks.                                                            |
| `HOST-D1-2`, `HOST-D2-1`                                | `6dc47618e`                           | Filter origin-specific cookies and reporting policies from proxied responses.                                                                 |
| `BACKUPHUB-DG-1`                                        | `86546b706`, `fd7191b27`              | Stream exports through the app worker with cancellation and a local Blob fallback.                                                            |
| `DIAG1-DG-1`                                            | `42397a244`                           | Bound repeated client-error samples and reserve diagnostic capacity for other events.                                                         |
| `LIVE-DG-1`                                             | `eb4cc3bc8`                           | Expire live-update connections at the verified deadline and retire their presence.                                                            |
| `SYNCA-DG-1`, `SYNCA-D1-1`                              | `bc450a5ca`, `fed01b4df`              | Start boot read timers after sign-in and allow bounded retries for slow conflict reads.                                                       |

### Related records covered by the same changes

These three P3 records and one medium-priority performance record overlap the changes above. They are separate from the 91 P2 records.

| ID               | Commit      | Resolution                                                                      |
| ---------------- | ----------- | ------------------------------------------------------------------------------- |
| `MCP-D2-6`       | `7ea854298` | Identify PDF files with uppercase extensions.                                   |
| `SETTINGS1-D1-5` | `6bcf6d225` | Validate all Vibe encodings before the picker replaces the saved configuration. |
| `TRANSL-D1-4`    | `db83647f3` | Describe the actual queue and exchange deadline for stored translations.        |
| `MEDIA-EG-1`     | `79001c574` | Keep the most recently used oversized model across local tasks.                 |

## High performance and P3 follow-up (2026-12-12)

The [High and P3 change log](high-p3-remediation-2026-12-12.md) connects all 32 outstanding High performance findings and 290 P3 records to their changes and prior fixes. The following batch started with 628 records including 118 medium and 252 low performance findings, 137 removal candidates and 121 test-only records.

## Med, Low and deletion review (2026-12-12)

The [performance and cleanup log](performance-cleanup-2026-12-12.md) records the outcome for all 118 Med and 252 Low performance findings and 137 deletion candidates. It lists partial improvements and intentional retentions separately. The 121 test-only records are outside this batch.

## Test-only review and independent follow-up (2026-12-12)

The [test-only review](test-only-review-2026-12-12.md) covers the final 121 records in the tracked worklist. It also revisits the nine partial improvements and three retentions from the preceding batch. Those 12 appear only once in the cumulative count of 1,145 reviewed IDs. Some contracts and test access remain intentionally. The original results and the separate manual checks above still apply.

## Limits

- **Three rounds do not reach the end.** 88 of the 114 lens chains stopped at the cap of three rounds, and in all 88 the third round still filed something new. The gap round ran at most once per cut and lens.
- **Nothing ran in a real browser except one probe.** `CBS2-D1-1` was reproduced in a local Chrome. Every other probe ran under Vitest (jsdom or Node) or as a Node script on this machine, with test doubles or a local test server for the network.
- **No request left the machine.** Provider behavior (a 400 for a repeated tool name, a refused tool exchange) is traced to the request body and no further.
- **Two findings are run for one half only.** `PLUGINA-DG-2`: the browser half is probed; the server half is by reading (the proxy route authenticates the caller and fetches the given URL with no check of the destination). `DIAG1-DG-1`: the ring half is probed (300 answers to a caller with no token push the server's own events out of the ring the owner reads); the pruning of the day files at the 64 MiB cap is by reading.
- **Ratings were not levelled across refuters.** Two refuters can rate the same kind of defect differently.

## Cost

- **Claude.** 867 Opus agents, 527 minutes of workflow time over five runs, 9.12 B tokens, 98% of them cache reads. On average a first-round finder took 13 to 17 minutes and 18 to 24 M tokens, a later-round finder 10 to 14 minutes and 16 to 20 M, a gap-round finder 9 to 12 minutes and 13 to 15 M, a verifier 2 to 4 M, a critic 7 to 10 M. A wave of 12 or 13 cuts used 27 to 33 points of the plan's weekly limit for all models (waves 1, 2 and 4; the limit was reset during wave 3, so its share cannot be read). No agent failed or was dropped in any run.
- **Codex.** The refuters of wave 1 used 9 points of the weekly limit, those of wave 2 used 2; the limit was reset between the refutations of waves 2 and 3, so the share of wave 3 cannot be read. The 13 refuter starts of wave 4 used about 59 M tokens for 52 candidates; the pilot's refuters used about 18 M for 15.
- **Orchestration.** One session, with the per-wave collection, the probe reruns and its own probes.

## What did not go as planned

- **The provider's filter stopped Sol often.** Codex stopped a turn with "flagged for possible cybersecurity risk" for 10 of the 17 Sol refuters of wave 1 (one of them twice), 1 of 4 in wave 2, 6 of 8 in wave 3 and 1 of 6 in wave 4, and three times on one candidate in the pilot. The stopped candidates went to Astra, so Astra judged many single-layer findings. It depends on what the candidates are about: imported content, growth, plugins and third parties were stopped; UI and settings defects almost never.
- **Astra stopped less, and continued.** A stopped Astra turn usually finished after one follow-up turn in the same thread, worded plainly.
- **Refuters did not always run the last step.** That is the source of the 16 verdicts the orchestrator finished with its own probes (see [Method](#method)). Most are about growth. One of them, `LIVE-DG-1` (a live-update socket that outlives its token), had stayed undecided after wave 2 and was settled during wave 4 on the repository's own listening test server with a two-second token.
- **Mistakes of the orchestrator.** In wave 3 a new clean-up script emptied a worktree before the rerun of its probes had finished; the probes were restored from the saved copies, rerun, and the script was fixed. Four assertions in the orchestrator's own probes were wrong on their first run (two in wave 3, two in wave 4) and were corrected before the passing runs. The first version of this report said every candidate had been probed; its check found `DIAG1-DG-1` confirmed by trace only, and the probe was written then.

## Check of this report

After it was written, six Opus agents read the report and the lists without the orchestrator's context: one as the triage session would, one checking every number and statement of the prose against the audit's data (727 claims), and four comparing each P1 entry with its refuter's report and the source. Eight more then read the refuter's report for each of the 85 P2 findings confirmed with a narrower scope. What that changed:

- The "Preconditions", "Narrower", "Ran" and "Note" lines of the P1 and P2 entries come from these readers.
- Two P1 findings (`SCRIPTS2-D1-1`, `SCRIPTS2-D1-3`) moved from the data-loss group to the wrong-result group: nothing is deleted in either.
- The fact check returned eleven mismatches and the triage reader seventeen problems; all were worked into this text and the lists (the probe coverage, whose verdict a final verdict is, the count of gaps, the number of Sol refuters stopped, the per-agent cost, what "already recorded" covers, the escaping of backticks in the lists, and others).
- 2 P2 entries got a note naming a further place the defect sits: `HOST-D2-1`, `PERSIST2-DG-1`.

## Lessons for the next run

- Split a file over 5,000 lines into its own cuts by line range, and run the critic's gaps: in the pilot the critics found ranges no round had cited in the largest files.
- Put a candidate about imported content, growth or a third party with Astra from the start, or alone in its own Sol agent so a stop does not take its siblings with it.
- Tell the refuter which small input shows growth (three sizes, a control, best of three), or plan for the orchestrator to measure it.
- Read a refuter's "refuted" before dropping a finding: several meant "not run".
- Ask the refuter for one sentence on what remains whenever it answers "narrower", and keep its "what ran" and "actor" cells in the index: the first list written from the index had neither.
- Rerun a probe before cleaning its worktree, and keep a copy of every probe outside it first.

## Raw material

Outside the repository, in `/home/codex/review-reports/static-audit-2026-12-10/`:

- `briefs/` (finder, round 2, verifier, critic, gap round, refuter), `cuts/` (the 57 cuts with their files) and `scripts/`.
- `findings/<cut>-<lens>-r<round>.md` and `findings/<cut>-<lens>-gap.md`: the finders' notes, with the code quoted and the call chain of every finding. `verdicts/`: the verifiers' notes.
- `refute/<refuter>.md`: the refuters' reports. `refute/scratch/<refuter>/`: their probe files with a README that says where each goes and how to run it. `refute/reruns/`: the output of the orchestrator's reruns. An entry of the P1/P2 list names its refuter. The fifteen pilot candidates and `LLM2-D1-3` have none named: the pilot's reports are named by area (`CLIENT-sol.md`, `MCP-astra.md`, `MCP-b-astra.md`, `MCP-sol-a.md`, `SRV-sol.md`; `MCP-sol-b.md` is the stub of a stopped turn), and the probe of `LLM2-D1-3` is in `refute/scratch/W1-astra-r9/`.
- The orchestrator's own probes with their measured figures: `refute/scratch/W3-orch/` and `refute/scratch/W4-orch/`; those of wave 1 are in the scratch folder of the refuter they completed, which the entry's "Orchestrator" line names.
- `index/findings.json` and `index/findings.md`: every finding as data and as one table. `waves/w<N>-notes.md`: the facts of each wave. `waves/report-check.json` and `waves/narrowing-notes.json`: the output of the readers that checked this report.

A path in an evidence line that starts with `refute/`, `findings/`, `verdicts/` or `index/` is in that folder. A probe file named there (`*.probe.test.ts`, `scratch-review/...`) is the refuter's own file: it was written into the refuter's worktree at the path its README gives, and a copy is in its scratch folder.
