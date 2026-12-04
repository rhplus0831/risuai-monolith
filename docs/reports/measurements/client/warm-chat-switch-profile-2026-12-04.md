# Warm chat switch CPU and Blink attribution — 2026-12-04

Measured 2026-12-04 at `ea831437b` on the Vite dev stack (`util/playwright/offline.sh`, `util/playwright/stack.mjs`) in headless Google Chrome `156.0.8078.47` on an AMD Ryzen 9 3950X (Linux, Node `24.21.0`, viewport 1280×800), plus offline analysis of the retained `26d04f548` traces behind [runtime-seam-phase2-2026-12-04.md](runtime-seam-phase2-2026-12-04.md).

Goal: attribute the ~260–300 ms renderer main-thread Long Task remaining on warm `A → B → A` switches over 101 cached rows (`src/lib/ChatScreens/ChatBody.svelte`).

## Live 100 µs CPU + Blink capture at `ea831437b`

- **Fixture.** Chat A with 100 alternating short user/assistant styled HTML rows plus 1 greeting (101 rows, translation off, one shared stylesheet), Chat B with 1 row. Warmed once, then traced across 5 warm returns (`click → settled`), attaching CDP `Profiler.setSamplingInterval({ interval: 100 })` and `Tracing.start({ categories: "devtools.timeline,v8.execute,blink.user_timing,toplevel" })` without source coverage/instrumentation.
- **Verification.** A separate untimed instrumented run confirmed all 101 rows hit `finishedRows` with `101` `ParseMarkdown` entries, `0` Markdown formatting calls, `0` `postTranslationParse` calls, `0` non-empty `trimMarkdown` / `trimMarkdownSharingStyles` / style restorations, and `101` `trimMarkdown("")` calls (which return before DOMPurify).

| Warm return | Longest `RunTask` (ms) | Click → settled (ms) |
| ----------- | ---------------------: | -------------------: |
| 1           |                264.759 |              384.238 |
| 2           |                246.785 |              347.409 |
| 3 (worst)   |            **274.948** |              389.013 |
| 4           |                230.077 |              335.317 |
| 5           |                229.465 |              353.634 |
| **Median**  |            **246.785** |          **353.634** |
| **p95**     |            **274.948** |          **389.013** |

## Exclusive Blink breakdown inside the Long Task (`ea831437b`)

Events are partitioned exclusively (nested events counted once):

| Blink activity               | Worst task (ms) |     Task % | Median (ms) | p95 (ms) |
| ---------------------------- | --------------: | ---------: | ----------: | -------: |
| Scripting / microtasks       |     **263.779** | **95.94%** |     235.177 |  263.779 |
| GC (incl. prologue/epilogue) |           7.777 |      2.83% |       8.284 |    8.587 |
| `UpdateLayoutTree`           |           1.425 |      0.52% |       1.385 |    1.477 |
| `ParseHTML`                  |           1.044 |      0.38% |       1.062 |    1.153 |
| `Layout`                     |           0.650 |      0.24% |       0.650 |    0.746 |
| Other                        |           0.273 |      0.10% |       0.309 |    0.615 |

Retained `26d04f548` traces showed the same partition on both plain styled rows (worst `338.191 ms`: `276.262 ms` scripting, `16.746 ms` GC, `1.730 ms` `UpdateLayoutTree`, `0.986 ms` `Layout`, `1.080 ms` `ParseHTML`) and auto-translated rows (worst `294.664 ms`: `242.619 ms` scripting, `30.909 ms` GC, `0 ms` style/layout). Style calculation and layout combined are **< 1%** of the Long Task.

## Sampled JS attribution inside the worst task (274.948 ms, 6,976 samples)

Weighted by actual sample `timeDeltas` clipped to `[291083717966, 291083992914] µs`:

### Non-overlapping bucket attribution

| Attribution bucket                                                  |      ms | Task % |
| ------------------------------------------------------------------- | ------: | -----: |
| Svelte component/effect execution and dependent app work            | 122.664 | 44.61% |
| Unresolved `(program)` / idle spans                                 |  47.395 | 17.24% |
| Native DOM calls + stylesheet setup + Blink style/layout/HTML       |  31.494 | 11.45% |
| CBS display prepass (outside `ParseMarkdown`)                       |  25.639 |  9.33% |
| Parser prep / cache / transform capture / hashing (`ParseMarkdown`) |  23.072 |  8.39% |
| Explicit Svelte `DEV` helpers (lower bound)                         |  15.042 |  5.47% |
| GC                                                                  |   7.777 |  2.83% |
| Other JS/native                                                     |   1.865 |  0.68% |

### Key inclusive / self frame timings (`src/` and Svelte runtime)

- **Microtask scheduler & effects:** `run_micro_tasks` **195.077 ms** incl. (`70.95%`), `update_effect` **202.520 ms** incl. (`73.66%`), `update_reaction` **202.187 ms** incl. (`73.54%`), `destroy_effect_children` **202.397 ms** incl. (`73.61%`).
- **Component & UI work:** `Chat.svelte` **142.805 ms** incl. (`1.059 ms` self), `ChatBody.svelte` **25.562 ms** incl. (`0.539 ms` self), `@lucide/svelte` icon nodes **45.288 ms** incl., `ChatRowStyles` **0.529 ms** incl., `chatStyles.acquire` **0.469 ms** self/incl., Svelte `{@html}` mounting (`html.js:72`) **1.793 ms** incl. (`0.933 ms` self).
- **Pre-cache preparation (`ParseMarkdown` entry path):** `ParseMarkdown` total **7.381 ms** incl. (`2.68%`; `prepareMarkdown` **6.677 ms** incl.), `captureTransform` **9.066 ms** incl. (`3.30%`), `parseAdditionalAssets` **1.459 ms** incl., `digestText` SHA-256 **1.081 ms** incl. (`0.174 ms` self), `finishedRows` cache `reuse` **1.533 ms** incl. (`0.033 ms` self), `prepareShownBody` **3.637 ms** incl. (`2.421 ms` self).

## Conclusion and limitations

- The Long Task is overwhelmingly synchronous Svelte component instantiation, signal/proxy graph reads, Lucide icon setup, and `$effect` flushing across all 101 rows (`122.664 ms` component/effect + `25.639 ms` CBS prepass + native DOM/styles), not CSS layout or the `ParseMarkdown` entry/cache lookup (`23.072 ms` combined; removing all identified preparation stacks would still leave ~249 ms).
- **Limitations:** Measured on the unminified Vite `DEV` build (`HMR` and inlined `DEV` checks add an unmeasured share beyond the explicit `15.042 ms` dev-helper floor, and `(program)` accounted for `48.011 ms` of native/program samples). Meaningful reduction requires changing mount scheduling (such as yielding across chunks in `Chats.svelte` `armDeferredRows()`) or slimming per-row Svelte controls rather than cache tweaks.
