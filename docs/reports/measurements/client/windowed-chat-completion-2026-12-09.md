# Windowed Chat Completion close-out figures

Measured 2026-12-09 at the pre-plan commit `a65c9f177` (every Before column) and after the Windowed Chat Completion
plan: the warm switch, the feed refresh and the job attach and resync at `4503619cc` (slices 1 to 5 landed), the two
Send tables at `607b30f74` (that commit plus a server fix for a tail job socket's attach patch; no client change), in
headless Google Chrome 158.0.8127.107 on an AMD Ryzen 9 3950X (32 threads, 31 GiB) under WSL2 (Linux 6.18.58.1), Node
24.21.0. Every figure comes from throwaway CDP probes that are not in the repository, adapted
from the ones behind [runtime-seam-phase2-2026-12-04.md](runtime-seam-phase2-2026-12-04.md), and ran on the Vite dev
stack (`startStack`) through `util/playwright/offline.sh`, from a separate read-only copy of each commit with its locked
dependencies. The 1-minute load average before each batch was 0.14 to 3.31; other sessions shared the machine.
The Chrome version differs from the 2026-12-04 reports, so compare with the pre-plan column here, not with those
figures.

## Warm chat switch

The fixtures and settle rule of the 2026-12-04 close-out: chat A holds 100 messages and a greeting, chat B one message;
10 warm `A → B → A` returns per fixture, each in a new browser context with a newly seeded chat A. The timed interval
runs from the click that reopens A until all 101 bodies have rendered, no row is held or pending, tracked requests are
idle and two animation frames have passed, confirmed by 1,500 ms of quiet. A deferred row has no `.risu-chat` element
until it is armed, so the 101-body count cannot be met before the last chunk: polling during the timed returns saw the
mounted count climb in steps of 12 (for example 21, 33, … 93, 101 on the plain fixture), one step every 29 to 60 ms,
before the settle mark. The Long Task figures are renderer-main `RunTask` events in the interval, traced without
coverage or the Profiler domain; the longest is the longest task whatever its length, a Long Task one of at least 50 ms.
Median / p95 (nearest rank, so with 10 returns the p95 is the worst return). The work counts come from one separate
untimed instrumented return per fixture and commit.

| Plain styled rows, no translation | Before          | After           |
| --------------------------------- | --------------- | --------------- |
| Longest `RunTask` (ms)            | 273.29 / 287.59 | 41.61 / 55.72   |
| Worst return (ms)                 | 287.59          | 55.72           |
| Returns with a Long Task          | 10 of 10        | 1 of 10         |
| Long Task total (ms)              | 273.29 / 287.59 | 0 / 55.72       |
| Click to settled (ms)             | 376.30 / 434.68 | 383.94 / 415.83 |
| Animation frames in the interval  | 7               | 25              |
| `finishedRows` hits               | 101             | 101             |
| Markdown formatting calls         | 0               | 0               |
| DOMPurify calls                   | 0               | 0               |
| Style restorations                | 0               | 0               |
| `ParseMarkdown` entries           | 101             | 101             |

| Auto-translated rows             | Before          | After           |
| -------------------------------- | --------------- | --------------- |
| Longest `RunTask` (ms)           | 260.46 / 281.64 | 39.87 / 64.22   |
| Worst return (ms)                | 281.64          | 64.22           |
| Returns with a Long Task         | 10 of 10        | 3 of 10         |
| Long Task total (ms)             | 363.05 / 392.65 | 0 / 64.22       |
| Click to settled (ms)            | 864.53 / 895.59 | 863.96 / 916.28 |
| Animation frames in the interval | 18              | 36.5            |
| `finishedRows` hits              | 101 + 101       | 101 + 101       |
| Markdown formatting calls        | 0               | 0               |
| Post-translation parses          | 0               | 0               |
| DOMPurify calls                  | 0               | 0               |
| Style restorations               | 0               | 0               |
| `ParseMarkdown` entries          | 101             | 101             |

The translated fixture hits the finished-row cache once before and once after translation for each of the 101 bodies.

The single 250 to 290 ms task is gone, and the median return stays under 50 ms on both fixtures, but 4 of the 20 returns
still had one Long Task of 51.56 to 64.22 ms (plain 55.72; translated 51.56, 54.97, 64.22). Each fell 68 to 220 ms
after the click, while chunks were being armed. In each, one Svelte `run_micro_tasks` call takes 28.96 to 43.92 ms
(the effect flush of the rows armed in that frame), V8 garbage collection events take 6.38 to 12.59 ms, and
`UpdateLayoutTree` takes up to 5.96 ms.

## Wire bytes

The fixture of the 2026-12-04 wire figures: one chat of 150 alternating messages of 3,500 B each (inline CSS and
prose), a Lua `editDisplay` listener, a local mock provider that streams its reply, the service worker active, no tab
plugin. Each scenario seeds its own character and chat and opens it in a new browser context; the open reads a 30-row
`chatWindows` window (rows 120 to 149, 4,196 to 4,198 W / 108,017 D). W is CDP encoded download bytes (headers included), D
decoded body bytes, upload the request bodies, WebSocket figures payload bytes. The job socket negotiates no
compression, so its payload bytes are about its wire size. The detached Send ran three times after and twice before,
the live-tail Send, attach and resync twice per commit; the first run is shown. Repeats matched within 52 B in chat
reads and per-frame sizes; the detached Send's job socket total varied by up to 309 B at `607b30f74` and 344 B at
`4503619cc` (one `chatPatch` fewer; the third run at `607b30f74` had a first patch of 576 B); transform requests and
uploads varied more (up to two more transform requests, 4,042 W and 11,980 B upload, in the pre-plan detached Send).

The detached Send fills the composer, jumps to message #10 (`requestMessageJump`), which holds rows 0 to 29 with
`hasNewer`, and clicks Send.

| Send from a detached older window       | Before                       | After (`607b30f74`)                            |
| --------------------------------------- | ---------------------------- | ---------------------------------------------- |
| HTTP download W / D                     | 19,966 / 541,243             | 15,162 / 291,155                               |
| HTTP upload B                           | 14,486                       | 15,902                                         |
| Whole-chat `chats` reads (count, W / D) | 1, 13,938 / 537,111          | 0                                              |
| `chatWindows` reads (count, W / D)      | 0                            | 1, 8,322 / 286,867 (rows 70–149)               |
| Job socket received B                   | 13,283                       | 13,277                                         |
| First chat frame                        | `chatPatch`, 1 row, 489 B    | `chatPatch`, 1 row, 489 B                      |
| `chatWindow` frames                     | 0                            | 0                                              |
| `chatPatch` frames                      | 8, 11,802 B                  | 8, 11,796 B                                    |
| Whole `resource` chat frames            | 0                            | 0                                              |
| Feed socket received B                  | 14,564                       | 14,560                                         |
| View afterwards                         | complete chat, reply in view | rows 70–151 (`hasNewer: false`), reply in view |

No `chatPatch` carried a `streamed` row in any scenario. In both columns the transcript ends at the reply row, inside
the viewport, with the scroller at its bottom.

A Send from the live tail, the 2026-12-04 case:

| Send from the live tail | Before                    | After (`607b30f74`)       |
| ----------------------- | ------------------------- | ------------------------- |
| HTTP download W / D     | 2,217 / 650               | 2,815 / 920               |
| Chat reads              | 0                         | 0                         |
| Job socket received B   | 13,284                    | 13,272                    |
| First chat frame        | `chatPatch`, 1 row, 490 B | `chatPatch`, 1 row, 490 B |
| `chatWindow` frames     | 0                         | 0                         |

The HTTP difference is one more `/api/transform` request (470 W / 142 D), a transform timing difference; the
`4503619cc` run of the same scenario had the Before column's 2,217 / 650. By the time the tab attaches, the job has
written the user message, so the tab's revision is no longer current. At `4503619cc` a `chatView=tail` socket had no
copy of its own to patch from and got its window snapshot instead, as its first chat frame: 108,075 B (31 rows) on the
live-tail Send, 286,923 B (81 rows) on the detached Send, for a job socket total of 120,863 B and 299,717 B. At
`607b30f74`, `attachChat` (`server/src/jobs/generationJobs.ts`) records the job's last delivered copy as the copy of a
tail socket that names that copy's revision and a row in it, so both Sends take the one-row `chatPatch` a legacy socket
takes.

The feed refresh holds the detached window of rows 0 to 29 open and writes to the chat from the probe through
`/api/resources/batch`: an append at the end, then a `setText` on message #12 (inside the window), then a `setText` on
message #140 (outside it).

| Detached window, remote change | Before                                 | After                                                              |
| ------------------------------ | -------------------------------------- | ------------------------------------------------------------------ |
| Append: reads, W / D           | whole `chats`, 14,019 / 537,218        | `chatWindows` `fromMessageId` #0, 8,356 / 287,289                  |
| Append: held afterwards        | complete chat, 151 rows                | rows 0–79 of 151, `hasNewer`                                       |
| Edit #12: HTTP W / D           | no request                             | 12,402 / 291,002 (window 8,367 / 287,296, transform 4,035 / 3,706) |
| Edit #140: HTTP W / D          | no request                             | 8,367 / 287,296 (window)                                           |
| Feed socket received B         | 975, 4,092, 4,092                      | 975, 4,092, 4,092                                                  |
| Row #10 top, scroller offset   | unchanged; offset −12,321 → −12,297 px | unchanged; offset −12,321 px throughout                            |

The refresh reads 80 rows from the first held row (`limit: 80`, `omitMeta: memos, oocLog`), not the whole chat, and
the view stays put. Before, the first refresh made the mirror complete and later changes applied from the feed frame
without a read; after, every remote change reads the window again.

The job attach and resync hold the tab at the live tail and the provider after its first chunk. An in-page wrapper of
the `WebSocket` constructor rewrites the tab's first job socket URL: `chatRevision` becomes the chat's revision from
before one more direct write, so it never matches; the legacy row also drops `chatView`, `tailFromMessageId` and
`omitMeta`. The probe then sends resyncs on the tab's own socket, `{ type: "resync", chatView: "tail",
tailFromMessageId: <first held row>, omitMeta: <the held window's> }` as the client builds it, and a bare
`{ type: "resync" }`. The tab installed every frame and rendered the reply.

| Job socket chat frames               | Before: tab's socket            | After: `chatView=tail`           | After: legacy socket            |
| ------------------------------------ | ------------------------------- | -------------------------------- | ------------------------------- |
| Attach at a mismatched revision      | `resource`, 151 rows, 537,207 B | `chatWindow`, 31 rows, 108,077 B | `resource`, 151 rows, 537,209 B |
| Job socket received B through attach | 540,436                         | 111,307                          | 540,438                         |
| Resync with the tail view            | `resource`, 152 rows, 538,701 B | `chatWindow`, 32 rows, 109,556 B | not sent                        |
| Bare resync                          | `resource`, 152 rows, 538,711 B | `chatWindow`, 32 rows, 109,566 B | `resource`, 152 rows, 538,703 B |
| HTTP chat reads                      | 0                               | 0                                | 0                               |

The pre-plan tab negotiates no view, so its socket is a legacy one and ignores the resync's view fields. The rest of
each job (release to `done`) received 9,559 to 9,564 B of `chunk`, `stage`, `chatPatch` and `done` frames.

## Conclusion and limitations

- (a) The warm switch no longer runs as one 250 to 290 ms task: the longest task falls to 41.61 / 55.72 ms (plain) and
  39.87 / 64.22 ms (translated) median / p95, with click to settled unchanged and Markdown formatting, DOMPurify and
  style restoration at 0. It is under the 50 ms threshold at the median, not at p95 or in the worst return: 4 of 20
  returns kept one Long Task of 51.56 to 64.22 ms.
- (b) No measured scenario reads the whole chat over HTTP after the plan, and a `chatView=tail` socket never gets a
  whole `resource` frame (a legacy socket gets one of 537 to 539 KB per mismatched attach or resync, a tail socket a
  108 to 110 KB `chatWindow`). At `607b30f74` both Sends attach with a one-row `chatPatch` (489 and 490 B) and no
  `chatWindow`, so the detached Send moves 28,439 B of HTTP W and job socket payload against 33,249 B before, and
  304,432 B decoded against 554,526 B; its remaining cost is the bounded 80-row live-tail read (8,322 W / 286,867 D).
  One cost remains at `4503619cc`: a detached window re-reads its 80 rows (287 KB decoded) on every remote change.
- Limitations: the unminified Vite dev build. The trace has no JS sampling, so the Long Task contents come from trace
  events only. The mismatched attach is forced by the URL rewrite and the resyncs are sent by the probe; neither came
  from a client-side mismatch. The remote changes are direct resource writes, not a second tab. Not measured: a
  Continue from a detached window, paging older rows, a tab with a whole-history plugin (`chatView=full`), and the
  callback barrier's windowed receipt read.
