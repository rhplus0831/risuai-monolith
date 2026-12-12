# Warm chat switch with smaller row batches

Measured on 2026-12-12 at `bd2c5f12f` and with the change to
[`Chats.svelte`](../../../../src/lib/ChatScreens/Chats.svelte). The [earlier measurement](windowed-chat-completion-2026-12-09.md#warm-chat-switch)
recorded a main-thread Long Task on four of 20 returns in Chrome 158. This comparison used Chrome 159 for
both builds.

## Results

Each cell in milliseconds gives the **median / maximum** across returns. A Long Task lasts at least 50 ms.
The initial task includes the click. The deferred column measures the longest task containing
`armDeferredChunk` on each return. The peak covers all main-thread tasks until settlement. The last
column counts returns with at least one Long Task anywhere in that interval.

| CPU slowdown | Chat       | Version |  Initial (ms) | Deferred (ms) |     Peak (ms) | Click to settled (ms) | With a Long Task |
| ------------ | ---------- | ------- | ------------: | ------------: | ------------: | --------------------: | ---------------: |
| Normal       | Plain      | Before  | 30.47 / 34.96 | 41.82 / 43.51 | 41.82 / 43.51 |       353.91 / 418.26 |          0 of 10 |
| Normal       | Plain      | After   | 27.56 / 29.83 | 27.00 / 29.04 | 27.56 / 29.83 |       417.71 / 451.51 |          0 of 10 |
| Normal       | Translated | Before  | 21.35 / 24.38 | 31.95 / 43.31 | 33.24 / 44.24 |       751.94 / 867.71 |          0 of 10 |
| Normal       | Translated | After   | 21.56 / 23.86 | 25.63 / 29.57 | 25.63 / 29.57 |       842.64 / 886.63 |          0 of 10 |
| 1.5×         | Plain      | Before  | 47.95 / 53.27 | 56.82 / 64.07 | 56.82 / 64.07 |       468.51 / 525.45 |           3 of 5 |
| 1.5×         | Plain      | After   | 43.45 / 48.93 | 38.09 / 43.48 | 43.48 / 48.93 |       572.69 / 611.64 |           0 of 5 |
| 1.5×         | Translated | Before  | 32.54 / 33.76 | 43.53 / 48.36 | 48.35 / 88.45 |     1094.77 / 1134.30 |           1 of 5 |
| 1.5×         | Translated | After   | 32.97 / 35.40 | 34.55 / 44.12 | 34.55 / 44.12 |     1262.68 / 1295.04 |           0 of 5 |

At normal speed neither version produced a Long Task in 20 returns. With CPU throttling, four of ten
returns produced a Long Task before the change and none did afterwards. Three plain returns crossed
50 ms during deferred mounting. The translated outlier came later during style recalculation and garbage
collection. The longest task across both throttled fixtures fell from 88.45 to 48.93 ms.

## Change and controls

The previous opening mounted up to eight messages initially and twelve more per animation frame
(`DEFERRED_MOUNT_CHUNK`).
Several frames of rendered rows could enter layout together. The new cap (`ROW_BATCH_SIZE`) is six for each
of these steps.
A reader scroll pauses layout between batches. Capture and explicit render waits still bypass staging. The [row tests](../../../../src/lib/ChatScreens/Chats.rows.opening.svelte.test.ts) drive frames
and scrolling with a controlled clock.

Spreading the work over more frames increased the median time to settle all 101 bodies at normal speed
by 64 ms for plain chat and 91 ms for translated chat. This includes offscreen rows. It does
not measure when the newest message first became visible. The number of deferred batches went from
8 to 16 on plain returns and from 9 to 17 on translated returns.

Separate instrumented runs on both versions counted 101 finished-body cache hits in plain chat.
Translated chat had 101 hits before translation and another 101 afterwards. Neither warm path formatted
Markdown, ran DOMPurify or restored styles. All timed returns displayed 100 messages and the greeting
without a new provider call.

The cold opens used to prime the caches also produced Long Tasks. At normal speed, 1 of 20 cold opens
before the change and 1 of 20 after it crossed 50 ms. Their worst tasks lasted 56.13 and 64.69 ms respectively.

## Method

- Headless Google Chrome 159.0.8154.58 at 1280 × 800, Node 24.21.0, AMD Ryzen 9 3950X, 32 logical CPUs,
  31 GiB RAM, WSL2. Separate copies used the locked dependencies and the [Vite dev stack](../../../../util/playwright/stack.mjs)
  under [loopback isolation](../../../../util/playwright/offline.sh). No type checks or full test suites
  ran alongside the final timed comparisons.
- The browser opened A, visited B and returned to A. A had 100 alternating messages and a greeting.
  B had one message and a greeting. Plain assistant rows shared two style rules. The translated fixture
  used a shared stylesheet with 501 selectors and a local font import, 12 fenced blocks per assistant
  message and a local translation provider. The timed return used the populated caches.
- At normal speed each of ten runs per fixture used a fresh browser context and newly seeded A. Fixture
  order alternated. The separate stress check used one fresh context per fixture and five warm returns.
  Chrome's CPU slowdown was set to 1.5× for each timed return and reset between visits.
- A DevTools trace recorded outermost `RunTask` events on `CrRendererMain` overlapping the click and settle
  marks. Settlement required all 101 expected texts, translations when enabled, loaded fonts, no held or
  pending rows, no pending tracked requests and two frames. A further 1,500 ms of quiet confirmed the mark
  and was excluded from the duration. Timed runs used no source instrumentation, coverage or CPU profiler.
- These tables cover warm returns on this machine. Cold opens, forcing all rows to mount via input or
  a render wait, and production builds are outside the comparison. A frame cap cannot guarantee an elapsed time on every device.
