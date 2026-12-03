# Transform cache-miss profile and compiled-regex cache

Measured 2026-12-03 at `44a8640f6` for slice 4 of the
[Transform Cache Stability and Compression plan](../../../plan/transform-cache-stability.md), on an AMD Ryzen 9 3950X
under x86-64 WSL2 with Node v24.21.0. The conclusion is in
[server generation](../../../structure/server-generation.md#transform-translation-and-memory-routes) and
[scripts and triggers](../../../structure/scripts-triggers.md#state).

## Command and fixture

A throwaway driver, not committed, built like `util/playwright/measureTransformLua.mjs`: the server runs in process
(`createServerContext`) and every request goes through `app.request`. The fixture is the one of the
[response measurement](transform-response-2026-12-03.md): one character and one chat of 30 messages of 3,072 source
bytes each, two display regex scripts, and one module whose Lua `editDisplay` edits the text. Each request asks for all
30 messages (`editdisplay`) with `noCache` on every target, and every answer returned 30 uncached results with the
expected text.

The stage rows come from temporary timers around `prepare`, `createRunSetup`, `head`, `tail` and `finish` in
`server/src/prompt/transform.ts` (removed afterwards): 21 measured batches after 12 warm-ups. The A/B rows ran without
those timers, alternating which variant went first in each pair, after 12 warm-ups per variant.

## Where a miss spends its time

| Stage of a 30-target miss           | Median per target | Median per batch | Share of batch wait |
| ----------------------------------- | ----------------: | ---------------: | ------------------: |
| Whole request                       |                 — |        109.00 ms |                100% |
| `prepare`                           |          0.110 ms |          3.42 ms |                3.1% |
| `createRunSetup` (in `prepare`)     |          0.040 ms |          1.24 ms |                1.1% |
| `head` (Lua `editDisplay`, trigger) |          1.596 ms |         49.44 ms |               45.4% |
| `tail` (CBS, regex, assets)         |          1.732 ms |         52.03 ms |               47.7% |
| `finish`                            |          0.045 ms |          1.38 ms |                1.3% |

Per-target setup (the owner and chat copies, run state, Lua bindings, CBS host, trigger runtime and caches) is about 3%
of a miss. The plan's rule was to share across targets only an immutable part costing about 10% or more, so nothing
beyond the already shared scope load is shared: the time is in the Lua and script stages each target runs on its own
text.

## Compiled-regex cache

| Warm pairs | Without the cache | With the cache | Median paired change |
| ---------- | ----------------: | -------------: | -------------------: |
| 41         |         104.24 ms |      104.37 ms |             −0.85 ms |
| 61         |         101.22 ms |      101.57 ms |             −0.20 ms |
| 102 (all)  |         102.50 ms |      102.88 ms |             −0.57 ms |

The per-worker cache of compiled expressions (`runRegexScripts`) shows no end-to-end gain on this fixture: the paired
differences lean slightly toward the cache while the medians lean the other way, both within the noise. V8 already
caches regexp compilation by source and flags, and two short patterns per message are a small part of `tail`. The
cache stays, bounded at 512 expressions per worker, for script sets with many or long patterns; this fixture does not
measure those.
