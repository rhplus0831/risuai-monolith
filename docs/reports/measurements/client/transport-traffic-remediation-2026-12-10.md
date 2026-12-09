# Browser-Server Transport Traffic Remediation close-out figures

Wire bytes measured 2026-12-10 at the pre-plan commit `888755a128b7da011a88421cbe136d3e6513003b` (`888755a12`,
every Before column) and at `4010604a2cea98746c6541cfe3d6116d7ba14c34` (`4010604a2`, slices 1 to 8 of the
Browser-Server Transport Traffic Remediation plan landed, every After column), with the probes of the 2026-12-09
transport traffic audit
([transport-traffic-audit-2026-12-09.md](../../audits/codebase/transport-traffic-audit-2026-12-09.md)), adapted. The
Audit column cites that audit's own figures, measured at `26060918d` before the Windowed Chat Completion plan landed;
it is not a run of this report. Machine: AMD Ryzen 9 3950X (32 threads, 31 GiB) under WSL2 (Linux 6.18.58.1), Node
`v24.21.0`, headless Google Chrome 158.0.8127.107 (the audit's version). Every probe ran under
`util/playwright/offline.sh` (loopback only) from a detached worktree of the measured commit with its locked
dependencies and its own `pnpm build`. The 1-minute load average was 0.5 to 1.0 during the loopback runs and 0.4 to
31 during the browser runs (both commits' browser probes ran side by side, and other sessions shared the machine);
the figures are bytes and counts, and the few timings are labelled as such.

Fixtures (the audit's, regenerated per run with the same seeds; random image and audio bytes differ per run):

- Loopback server probes: a production `createServerContext` on `127.0.0.1:6282` with a mock OpenAI-compatible SSE
  provider and a mock Realm hub. 200 messages, 64 / 512 / 2,048 KiB character descriptions, 50 checkpoints, 50
  captures plus one of about 10 MiB, 30 CJK search hits, 530 Data Health findings (500 returned), 50 jobs of 32 spans,
  100 then 200 request rows and shares, 300 diagnostics events, 500 asset keys, Structured Memory with a 48 KiB scene
  page, and three remote relay drafts of 32 / 256 / 768 KiB.
- Browser probes: `server/src/main.ts` on port 6281 serving `dist/`, seeded with 20 characters (256 KiB and 1 MiB
  descriptions among them), 10 modules, 80 lore entries, 3 chats of 200 / 150 / 200 messages (the heavy one with 2 MiB
  of `supaMemoryData`), 36 media inlays (PNG, WebP, WebM, WAV), 3 signature inlays, a 7,000 × 7,000 unreferenced PNG,
  and a chat with 16 MiB of memory metadata for the overflow page.

Compression, field omission and request elimination overlap: the savings below must not be summed across tables.

## HTTP route compression (slice 1)

Every request offers `Accept-Encoding: zstd, gzip`. Body bytes are the encoded HTTP body (headers and chunk framing
excluded). The audit column gives the audit's identity body and, in brackets, its offline `zstd-1` counterfactual of
that body.

| Route (fixture)                                        | Before                              | After                         | Audit                                                 |
| ------------------------------------------------------ | ----------------------------------- | ----------------------------- | ----------------------------------------------------- |
| `GET /api/chat-checkpoints` (50 rows)                  | 200 identity 44,995                 | 200 zstd 2,001                | 44,995 (1,993)                                        |
| `GET /api/chat-history/captures` (50 rows)             | 200 identity 46,926                 | 200 zstd 5,503                | 46,926 (5,500)                                        |
| `POST /api/chats/search` (30 CJK hits)                 | 200 identity 41,539                 | 200 zstd 472                  | 41,539 (472)                                          |
| `POST /api/translate/message` (40 KiB)                 | 200 identity 41,138                 | 200 zstd 8,802                | 41,138 (8,803)                                        |
| `POST /api/storage/health/scan` (500 findings)         | 200 identity 112,322                | 200 zstd 17,512               | 112,322 (17,513)                                      |
| `GET /api/diagnostics` (300 events)                    | 200 identity 34,064                 | 200 zstd 962                  | 34,064 (972)                                          |
| `GET /api/request-history` (50 rows)                   | 200 identity 34,024                 | 200 zstd 2,018                | 34,024 (2,018)                                        |
| `GET /api/request-history/shares` (100 / 200)          | identity 9,111 / 18,211             | identity 9,111 / 18,211       | 9,111 / 18,211                                        |
| `POST /api/assets/missing` (500 missing keys)          | 200 identity 39,013                 | 200 zstd 16,802               | 39,013 (16,802)                                       |
| `POST /api/tokens/encode` (64 KiB text)                | 200 identity 51,053                 | 200 zstd 12,307               | 51,053 (12,307)                                       |
| `POST /api/character-trash/trash` (2 MiB card)         | 200 identity 2,098,274              | 200 zstd 428,561              | 2,098,274 (428,558)                                   |
| `POST /api/character-trash/restore` (2 MiB card)       | 200 identity 2,098,239              | 200 zstd 428,527              | 2,098,239 (428,523)                                   |
| `GET /api/remote-commands/:id` pickup (32/256/768 KiB) | identity 33,079 / 262,455 / 786,743 | zstd 7,289 / 54,127 / 160,966 | 33,079 / 262,455 / 786,743 (7,291 / 54,130 / 160,969) |
| `GET /api/remote-commands/:id/status` (32 KiB notice)  | 200 identity 32,932                 | 200 zstd 7,123                | 32,932 (7,123)                                        |
| `GET /api/generations/:id` (finished job)              | 200 identity 406                    | 200 identity 406              | not measured                                          |

The share lists and the generation status are routed through `compressedJson` after the plan but stay under its
32 KiB threshold here, so they remain identity (the status answer now carries `Vary: Accept-Encoding`). The 64 KiB and
512 KiB trash and restore replies compress the same way (66,652 → 14,391 B and 525,407 → 107,965 B for the trash
reply). The 409 merge refusal (27,526 B identity) is an error reply and is unchanged. The stored translation's feed
`change` frame is 41,629 B at both commits; only its HTTP body is compressed.

`pickEncoding` negotiation over the harness route that calls the production helper (`/__probe/compressed-json/:size`):

| Offer                      | 8 / 16 KiB JSON | 32 KiB Before | 32 KiB After    | 64 KiB Before | 64 KiB After    |
| -------------------------- | --------------- | ------------- | --------------- | ------------- | --------------- |
| `zstd, gzip`               | identity (both) | zstd 7,066    | zstd 7,066      | zstd 13,739   | zstd 13,739     |
| `identity;q=1, gzip;q=0.1` | identity (both) | gzip 7,360    | identity 32,768 | gzip 14,473   | identity 65,536 |
| `gzip;q` (no value)        | identity (both) | gzip 7,360    | identity 32,768 | gzip 14,473   | identity 65,536 |
| `br`                       | identity (both) | identity      | identity        | identity      | identity        |

The Before column matches the audit's negotiation table exactly. After the plan, a higher `identity` quality and a bare
`;q` both answer identity.

## Capture download (slice 1)

`POST /api/chat-history/download` for the capture of about 10 MiB (10,497,199 decoded bytes), one request per offer.
Times are one loopback run each, with no bandwidth limit: they show the compressor's added server time, not a
transfer saving.

| Offer        | Before                       | After                         | Audit (identity, offline `zstd-1`) |
| ------------ | ---------------------------- | ----------------------------- | ---------------------------------- |
| `zstd, gzip` | identity 10,497,199 B, 95 ms | zstd 2,141,710 B, 134 ms      | 10,497,199 (2,141,829)             |
| `gzip`       | identity 10,497,199 B, 92 ms | gzip 2,277,764 B, 148 ms      | (gzip-1 2,277,764)                 |
| `identity`   | identity 10,497,199 B, 95 ms | identity 10,497,199 B, 100 ms | —                                  |

First byte arrived after 26 to 33 ms before and 30 to 38 ms after. After the plan the download carries
`Vary: Accept-Encoding` with every offer.

## `/hub-proxy/*` revalidation against a mock hub (slice 1)

The mock hub answers `ETag: "realm-image-v1"` with `Cache-Control: no-cache`, and `304` to a matching
`If-None-Match`. This is a loopback mock: the saving against the live hub is not measured, and no external host was
contacted.

| Request                                                | Before         | After              | Audit          |
| ------------------------------------------------------ | -------------- | ------------------ | -------------- |
| First proxied read, 500 KiB body                       | 200, 512,000 B | 200, 512,000 B     | 200, 512,000 B |
| Proxied read with the browser's `If-None-Match`        | 200, 512,000 B | 304, 0 B           | 200, 512,000 B |
| Validator seen by the mock on that read                | none           | `"realm-image-v1"` | none           |
| Direct read of the mock with `If-None-Match` (control) | 304, 0 B       | 304, 0 B           | 304, 0 B       |

A second check (new for this report) loads a page holding `<img src="/hub-proxy/image.png">` twice in headless Chrome
(two navigations, a 530,637 B PNG from the mock). On the second load Chrome sends `If-None-Match: "realm-image-v1"` at
both commits. Before, the proxy dropped it and the browser received 200 with 531,193 B (CDP encoded length, headers
included); after, the mock saw the validator and the browser received 304 with 441 B.

## Generation socket chunks (slice 2)

The 80-update punctuation-trimming streaming generation (125 ms apart, about 10 s), one owner job socket and three
feed sockets. Wire bytes include frame headers.

| Owner job socket, server to client | Before        | After      | Audit         |
| ---------------------------------- | ------------- | ---------- | ------------- |
| `chunk` frames                     | 81            | 20         | 81            |
| Empty-suffix (`text: ""`) frames   | 61 (12,941 B) | 0          | 61 (12,941 B) |
| `chunk` wire bytes                 | 19,047        | 6,093      | 19,047        |
| Last `seq`                         | 81            | 20         | —             |
| All frames, wire bytes             | 100, 41,720   | 39, 28,764 | 41,720        |

Before, the last chunk was the empty repeated value; after, the 20 chunks are the 20 text changes and `seq` is
contiguous from 1 to 20. Each feed socket received 28 frames, 32,421 B before and 32,420 B after: the owner's
checkpoint feed bodies (`T2-9c`) are deferred by the plan and unchanged.

## `emitRecords` per-socket dedupe (slice 2)

The audit's controlled runner pushes a 1 MiB character and a separate 200-message chat after each of three small
character changes, then once more unchanged.

| Owner job socket `resource` frames | Before                         | After         | Audit                          |
| ---------------------------------- | ------------------------------ | ------------- | ------------------------------ |
| Frames                             | 8                              | 4             | 8                              |
| Same-revision repeat frames        | 4                              | 0             | 4                              |
| Repeat bytes / total bytes         | 1,693,785 / 5,058,420 (33.48%) | 0 / 3,364,635 | 1,693,785 / 5,058,420 (33.48%) |

The owner socket's total fell from 5,059,571 B (12 frames) to 3,365,786 B (8 frames), exactly the repeat bytes.

## Window metadata omission and `listRefresh` (slice 3)

CDP encoded download (headers included) and request-body upload, `chatWindows` reads only.

| Read                                                   | Before                                                | After                           | Audit                 |
| ------------------------------------------------------ | ----------------------------------------------------- | ------------------------------- | --------------------- |
| Three overlapping 80-row pages, 2 MiB `supaMemoryData` | 3 reads, 657 up / 1,268,792                           | 3 reads, 846 up / 54,850        | 3, 657 / 1,268,776    |
| Per page: metadata in the answer                       | 2,097,152 B of `supaMemoryData` (2,191,107 B decoded) | `metaOmitted`, 89,410 B decoded | ~404 KB/page repeated |
| Next page with 16 MiB metadata                         | 2 reads, 451 up / 3,229,952                           | 1 read, 278 up / 6,093          | 2, 451 / 3,229,959    |
| Rows in that page's answer                             | 1 (continuation needed)                               | 79                              | 1                     |
| `listRefresh` character read during a chat-list race   | 1 read, 110 up / 214,205                              | none (summary reads only)       | 1, 110 / 214,205      |

The overflow chat's first window (`limit: 30`, held revision none) still reads its 16 MiB metadata once at both
commits (127 up / 3,229,108 and 3,229,109 B): the omission applies only when the tab already holds the body revision.
In the `listRefresh` race phase all `/api/resources/read` traffic fell from 3 reads / 216,976 B to 3 summary reads /
4,231 B. The `ensureChatMetaLoaded` race (`chatRows → moved → chats`) still makes its two reads, 264 up / 46,610 B
before and 46,612 B after: the plan keeps that whole `loadChat` fallback (see Not In This Plan).

## Warm background transform (slice 4)

`/api/transform` requests in the warm `A → B → A` return (audit `sw-chat-A-warm-return`) and in the audit's
transcript-dependent fixture. Upload / encoded download.

| Phase                                          | Before                          | After                       | Audit               |
| ---------------------------------------------- | ------------------------------- | --------------------------- | ------------------- |
| Warm A→B→A: request with the background target | 104,418 / 21,122                | 2,130 / 922                 | 113,544 / 22,800    |
| Background target sent as                      | 102,433 B source, no `knownKey` | `knownKey` + `sourceDigest` | full source         |
| Warm A→B→A: all transform requests             | 3, 114,424 / 24,871             | 3, 12,136 / 4,671           | —                   |
| Transcript-dependent fixture, warm return      | 4, 114,864 / 25,363             | 4, 12,576 / 4,999           | 113,544 / 22,950    |
| Same, after a suggestion-only chat save        | 8, 156,304 / 93,199             | 8, 156,668 / 85,244         | 2, 153,664 / 31,206 |
| Same, first (cold) return                      | 8, 156,304 / 93,198             | 8, 156,668 / 85,245         | —                   |

After a chat revision change the transform cache misses at both commits: after the plan the digest-only background
target is answered `needSource` and resent with its source, so that phase uploads 364 B more and downloads 7,955 B
less. The audit counted 2 requests for that phase; this run counts every `/api/transform` request in it.

## `CharConfig` token counts on a non-main tab (slice 5)

The probe sets `CharConfigSubMenu` to 1 (Display), opens Character Settings, then sets it to 0 (the main tab).

| `/api/tokens/count`                | Before                    | After                     | Audit                                    |
| ---------------------------------- | ------------------------- | ------------------------- | ---------------------------------------- |
| Opened on tab 1, before the switch | 3 calls, 262,934 up / 886 | 0 calls                   | 3 calls, 262,934 / 886 (opened on tab 0) |
| After switching to tab 0           | 0 calls                   | 3 calls, 262,934 up / 886 | —                                        |

The counts move to the moment the main tab is shown; their size is unchanged.

## Previews, Inlay Explorer and inlay revisits (slice 5)

| Journey                                                      | Before                                                       | After                                                                                          | Audit            |
| ------------------------------------------------------------ | ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- | ---------------- |
| Emotion previews, worker active (6 images)                   | 1 network miss, 3,153,044 B (1024 px PNG original)           | 0 network bytes: `?w=256` URLs, the 1024 px image's thumbnail already held (21,854 B at setup) | 3,153,044        |
| Same after `Network.clearBrowserCache`, worker still active¹ | 6 responses, 3,364,812 B (original 3,153,044 B)              | 11 responses, 237,453 B (thumbnail 21,902 B)                                                   | 3,364,814        |
| Emotion previews, verified workerless run                    | 0 network bytes: blob holds of the originals (1024 px)       | 0 network bytes: blob holds of the originals (1024 px)                                         | 0                |
| Inlay Explorer, no playback, worker active                   | 40 responses, 884,575 B (8 WAV 260,976 B + 8 WebM 119,320 B) | 24 responses, 504,097 B (no audio or video)                                                    | 37, 878,488      |
| Inlay Explorer, no playback, verified workerless             | 40 responses, 884,481 B                                      | 24 responses, 504,263 B                                                                        | 878,539          |
| Cross-tab unrelated edit, then 5-inlay chat revisit, worker  | 5 inlay metadata GETs, 68,650 B                              | 0 inlay metadata GETs                                                                          | 5 GETs, 68,653 B |
| Same, verified workerless                                    | 5 inlay metadata GETs, 68,653 B                              | 0 inlay metadata GETs                                                                          | 5 GETs, 68,650 B |

¹ The audit's `workerless-emotion-preview-cold` phase: `?safe=sw` does not keep the worker away, so it is a
cache-cleared, worker-controlled run, not a workerless one. In the verified workerless run (the service worker API
hidden) previews are `LazyFileSrc` holds of the original at both commits, as the plan intends. The whole revisit
phase moved 130,397 B before and 58,072 B after with the worker, 95,364 B and 6,505 B workerless; its other requests
(transforms and chat reads) differ for the slice 4 and slice 3 reasons above.

## Structured Memory scene budget (slice 6)

| Scene budget read (48 KiB scene page) | Before                                                         | After                                                           |
| ------------------------------------- | -------------------------------------------------------------- | --------------------------------------------------------------- |
| What `PagesTab` requests              | `?sceneBudget=1`: zstd 10,627 B (49,513 decoded, whole record) | `?sceneBudget=only`: identity 120 B `{ revision, sceneBudget }` |
| `?sceneBudget=1` at the same commit   | zstd 10,627 B                                                  | zstd 10,625 B                                                   |

The audit measured the `?sceneBudget=1` read at 10,626 B. A server without the plan treats `?sceneBudget=only` as
no budget and answers the record (10,586 B); the plan's client and server ship together. Tab switches still reread
`/contents` (see Not In This Plan).

## Storage oversized preview and scan replies (slice 7)

| Request                                                        | Before                                           | After                                     | Audit          |
| -------------------------------------------------------------- | ------------------------------------------------ | ----------------------------------------- | -------------- |
| `GET /api/assets/preview/:hex`, 7,000 × 7,000 PNG, first visit | 200 `no-store`, 672,576 B                        | 413, 543 B of headers, 45 B body declared | 672,576 B      |
| Same, second visit                                             | 200 `no-store`, 672,576 B                        | 413, as above                             | 672,576 B      |
| `POST /api/assets/scan?compact=1`, 450 candidates              | 202 zstd 15,786 B (55,039 decoded; flag ignored) | 202 identity 28 B `{ running, version }`  | —              |
| `POST /api/assets/scan` (unchanged default), same store        | 202 zstd 15,786 B                                | 202 zstd 15,787 B                         | 15,787 B       |
| Post-boot feed reconciliation, cold boot                       | 2 requests, 418 + 11,002 B                       | 1 request, 11,002 B                       | —              |
| Post-boot feed reconciliation, warm reload                     | 2 requests, 419 + 13,495 B                       | 1 request, 13,495 B                       | 419 + 13,495 B |

After the plan Chrome cancels the 413 image load once its headers arrive, so CDP reports no encoded length for it;
the header and declared body sizes come from the response record. The Storage page shows its icon fallback, so the
probe's wait for a preview image timed out at the after commit (the requests were captured). The reconciliation rows
are the `since === until` delta query (`/api/resources/revisions?since=…&until=…`), now skipped, and the full listing.

## Traffic Meter against CDP (slice 8)

Isolated in-page requests; meter rows are the `risu-traffic` IndexedDB deltas of the phase, grouped by each commit's
own `trafficGroup`. Upload / download in bytes. The meter reads Resource Timing's `transferSize`, whose header part the browser estimates (a retained limitation), so its download figures differ from CDP's by a few bytes.

| Case                                                            | CDP                                        | Meter before                | Meter after                      | Audit (meter) |
| --------------------------------------------------------------- | ------------------------------------------ | --------------------------- | -------------------------------- | ------------- |
| Pure `chatWindows` read                                         | 124 / 18,936, Chat                         | 124 / 18,931, **Other**     | 124 / 18,931, Chat               | Other         |
| `refs + chatWindows` read                                       | 165 / 35,510, Other (mixed)                | 165 / 35,481, **Data**      | 165 / 35,481, Other              | Data          |
| `/api/ooc/answer` (probe body, 400 reply)                       | 14 / 356, Chat                             | 14 / 367, **Other**         | 14 / 367, Chat                   | Other         |
| SW-local `/sw/register/*`, 4 KiB body                           | 0 / 0 (worker answered)                    | **4,096** / 0, Resources    | 0 / 0                            | 4,096 phantom |
| Pre-aborted fetch, 4,145 B body                                 | not sent                                   | **4,145** / 0, Data         | nothing                          | 4,145 phantom |
| `fetch(Request)` with a 4,145 B body                            | 4,145 / 3,189, Data                        | **0** / 3,184, Other        | **0** / 3,184, Other (unchanged) | 0 / 3,184     |
| Typed-subarray body, 4,145 B                                    | 4,145 / 3,189, Data                        | 4,145 / 3,184, Other        | 4,145 / 3,184, Other             | bytes matched |
| String body, 4,145 B                                            | 4,145 / 3,189, Data                        | 4,145 / 3,184, Data         | 4,145 / 3,184, Data              | matched       |
| Mixed feed `change` (CJK record + ASCII chat), 2 tabs × 7,832 B | records 10,162 / chats 5,502 (UTF-8 split) | records 6,250 / chats 9,414 | records 10,162 / chats 5,502     | source only   |
| Page `fetch` of a direct asset, twice, worker controlling       | 2 HTTP cache hits, 0 transfer              | 0 cached counted            | 2 cached                         | source only   |

The `fetch(Request)` upload is not counted at either commit (Not In This Plan). A typed-array body keeps its bytes but
not its read detail, so it lands under Other at both commits; the plan did not change it.

## Not measured or not delivered

- Not delivered by the plan, and unchanged where the probes show it: the `ensureChatMetaLoaded` `"moved"` race keeps
  the whole `loadChat` fallback (two reads, 46,610 / 46,612 B above); Structured Memory tab switches keep rereading
  `/contents` (only `?sceneBudget=only` is new); the Traffic Meter still does not count `fetch(Request)` upload bodies
  (0 of 4,145 B above); held previews use `?w=256` only under a capable service worker (the verified workerless run
  holds the originals at both commits); a newer tab against a downgraded server has no HTTP 400 fallback for
  digest-only background targets (a Limitation, nothing to measure).
- Also unchanged by design: the owner's checkpoint feed bodies during streaming (32,421 / 32,420 B per feed socket),
  uncompressed WebSockets, the 409 merge refusal, `/api/backups/export` archives, and the Resource Timing header estimate the meter reads (ContextMeter count: CDP 295 B, meter 315 B at both commits).
- Not measured: the hub saving against the live hub; the Structured Memory panel's tab sequence (the probes' Facts and
  Coverage clicks time out at both commits, as in the audit, so no `/contents` reread figure is reported); the dialog
  and request-history refresh trimming of slice 7 and the `Suggestion` input guard of slice 6 (no audit probe drives
  them); the trash-state metadata fence of slice 3 (a correctness change). The streaming checkpoint overlap, WebSocket
  DEFLATE replay, upload-compression and native-archive counterfactuals of the audit are offline estimates outside the
  plan and were not recomputed.

## Method

Commands, from each measurement worktree (`/home/codex/worktrees/tt-closeout-before` at `888755a12`,
`/home/codex/worktrees/tt-closeout-after` at `4010604a2`, both removed afterwards):

```sh
pnpm install --frozen-lockfile --offline
pnpm build   # vite build --sourcemap at both commits: dist/assets/*.js.map for the export map
ROOT=$PWD OUT=<results>/<before|after> util/playwright/offline.sh pnpm exec node <probes>/w2-runtime.mjs all
ROOT=$PWD OUT=… util/playwright/offline.sh pnpm exec node <probes>/w2-channels-backups.mjs
ROOT=$PWD OUT=… util/playwright/offline.sh pnpm exec node <probes>/w2-supplemental.mjs
ROOT=$PWD OUT=… util/playwright/offline.sh pnpm exec node <probes>/hub-browser.mjs
ROOT=$PWD OUT=… util/playwright/offline.sh pnpm exec node <probes>/w2-{main,supplement,final-flows,preview,workerless}.mjs
ROOT=$PWD OUT=… METER_OOC_CHAT=<0|1> node <probes>/w2-analyze.mjs
node <probes>/summarize-server.mjs <results>/<before|after>
node <probes>/summarize-browser.mjs <results>/<before|after>
```

Adaptations of the audit's probes (the full diff is `probes/adaptations.diff`):

- `ROOT` and `OUT` are environment variables (`bundle-exports.mjs`, `w2-wire-lib.mjs`, `w2-harness.mjs`), and
  `w2-fixture.mjs` imports `util/playwright/modelProfiles.mjs` from `ROOT`. The bundle export map resolved every name
  the probes call at both commits.
- `w2-runtime.mjs`: the capture download is also requested with a gzip-only and an identity offer; the scene page is
  also read with `?sceneBudget=only`; the finished generation's status is read (`GET /api/generations/:id`); the
  pre-plan expectations (81 chunk frames, a 512,000 B conditional hub read) are recorded rather than asserted.
- `w2-supplemental.mjs`: after the default scan admission, a second scan is admitted with `?compact=1`.
- `w2-main.mjs`: Character Settings opens with `CharConfigSubMenu` at 1 and then switches to 0 (two phases), in place
  of the audit's single open on tab 0.
- `w2-supplement.mjs`: three meter phases added after the audit's fetch-body phases: a `POST /api/ooc/answer` with a
  probe body (answered 400), two page `fetch`es of a direct asset already fetched twice, and a second tab saving a
  CJK-heavy character name and an ASCII chat note in one batch (a mixed feed `change`).
- `w2-analyze.mjs`: the meter side groups `/api/ooc/` as Chat only at the after commit (`METER_OOC_CHAT=1`, the
  plan's one change to `trafficGroup`); the CDP side always counts it as Chat.
- New: `hub-browser.mjs` (the two-navigation hub image check), `summarize-server.mjs` (replaces the audit's
  `w2-compare.mjs`, whose checkout-cleanliness and pre-plan assertions do not apply) and `summarize-browser.mjs`
  (extracts the request subsets above from the raw CDP captures).

The probes, run logs and raw outputs (`results/<before|after>/`: `w2-runtime-all.json`, `w2-channels-backups.json`,
`w2-supplemental.json`, the per-request `w2-runtime-http-*.json`, `hub-browser.json`, the browser `w2-*.json`
captures, `w2-phases.csv`, `w2-groups.csv`, `w2-http.csv`, and `server-summary.json` / `browser-summary.json`)
are in `/home/codex/review-reports/transport-traffic-remediation-closeout-2026-12-10/`. The audit's own probes and
data stay in `/home/codex/review-reports/transport-traffic-audit-2026-12-09/`.

## Conclusion

- Slice 1: eleven of the twelve route families now answer zstd on this fixture at the sizes the audit's offline
  counterfactuals predicted (the share lists and the generation status stay identity under the 32 KiB threshold).
  The capture download is 2,141,710 B with zstd and 2,277,764 B with gzip instead of 10,497,199 B, for 39 ms (zstd)
  and 56 ms (gzip) more on loopback in one run each. A matching validator through `/hub-proxy/` now gets `304` from
  the mock hub, and Chrome does send that validator on a second image load; the live hub was not measured.
- Slice 2: the streaming generation sends 20 chunks instead of 81, with no empty suffix, and the repeated
  `emitRecords` pushes (1,693,785 B) are gone.
- Slices 3 to 8: window pages at a held revision fall from about 423 KB to 18 KB each, the 16 MiB metadata page from
  3.2 MB to 6 KB, the warm background transform from 104,418 / 21,122 B to 2,130 / 922 B, the scene budget read from
  10,627 B to 120 B, the oversized Storage preview from 672,576 B per visit to a 413, and the Explorer by the 380,296 B
  of unplayed audio and video. The `CharConfig` counts are deferred to the main tab, not made smaller. The meter now
  agrees with CDP on every case above except the `fetch(Request)` upload and the typed-array read detail.
