# Pre-memory preparing and concurrent card counting — 2026-12-04

Measured 2026-12-04 on `dev` at `ea831437b` (Node `24.21.0`, AMD Ryzen 9 3950X, in-memory SQLite and resource store). Percentiles are **median / p95 ms** (`nearest rank`, `sorted[ceil(0.95 * n) - 1]`) across `21` samples (`preparing` and `card`) or `61` samples (`SQLite`).

Goal: resolve two open benchmark questions from `docs/backlog/deferred-work.md`:

1. Investigate pre-memory `preparing` stage latency (`+3.1 s` historical observation) and remaining SQLite page-history cost (`readMemoryRecords` `promptOnly: true`).
2. Measure whether concurrent `Promise.all` token counting in `buildMemoryCard` (`server/src/prompt/memory/structured/card.ts`) helps or hurts vs sequential dispatch.

## Part 1 — Pre-memory `preparing` breakdown and `readMemoryRecords`

- **Fixture.** Synthetic `50`-turn (`100` messages) and `200`-turn (`400` messages) chats, `4,096` UTF-8 bytes of Korean text per message, `3` pure `editprocess` regexes, CBS macros in prompts, real regex and tokenizer (`o200k_base`) workers, in-memory store, inert provider/embedding boundaries. Scalar LRU (`10,000` entries) stayed active per `server/src/prompt/tokens.ts`; encoded-ID cache (`TOKEN_CACHE_SIZE = 1500`) toggled with the setting; regex LRU toggled cold vs warm (`server/src/prompt/scripts.ts`). Cold token runs made `103` (`50` turns) / `403` (`200` turns) worker calls; cold regex runs made `101` / `401` worker calls; warm runs made `0` worker calls.

| Turns | Token cache         | Regex LRU |    Preparing (ms) |     Assembly (ms) | `editprocess` (ms) |        CBS (ms) |     Tokenize (ms) |      Other (ms) |
| ----: | ------------------- | --------- | ----------------: | ----------------: | -----------------: | --------------: | ----------------: | --------------: |
|    50 | Bypass              | Cold      | 185.823 / 205.377 | 185.643 / 205.225 |    61.230 / 69.417 | 18.250 / 19.298 | 100.710 / 113.662 |   4.754 / 5.890 |
|    50 | On, cold            | Cold      | 187.408 / 217.716 | 187.248 / 217.513 |    60.608 / 74.552 | 18.203 / 19.581 | 103.789 / 120.372 |   4.650 / 5.951 |
|    50 | Off, scalar warm    | Cold      |   85.826 / 96.602 |   85.686 / 96.224 |    57.936 / 65.216 | 18.139 / 20.756 |     4.602 / 5.437 |   4.452 / 5.066 |
|    50 | Off, scalar warm    | Warm      |   20.553 / 24.503 |   20.407 / 24.301 |      4.002 / 4.553 |  9.097 / 11.491 |     3.185 / 3.728 |   3.812 / 4.227 |
|    50 | On, scalar warm     | Warm      |   21.177 / 24.583 |   21.037 / 24.421 |      4.010 / 4.739 |  9.344 / 12.274 |     3.194 / 3.497 |   3.794 / 4.141 |
|    50 | On, scalar warm+Lua | Warm      |   23.886 / 25.618 |   23.751 / 25.471 |      3.887 / 4.071 |  9.288 / 11.297 |     3.024 / 3.237 |   6.612 / 7.371 |
|   200 | Bypass              | Cold      | 726.819 / 782.084 | 726.658 / 781.848 |  237.768 / 263.594 | 74.924 / 77.607 | 396.246 / 421.588 | 17.432 / 20.356 |
|   200 | On, cold            | Cold      | 736.816 / 782.494 | 736.639 / 782.313 |  237.055 / 256.446 | 74.980 / 77.973 | 408.509 / 431.030 | 17.767 / 20.086 |
|   200 | Off, scalar warm    | Cold      | 333.736 / 354.866 | 333.549 / 354.642 |  224.983 / 245.139 | 74.515 / 76.852 |   18.408 / 19.526 | 16.429 / 16.971 |
|   200 | Off, scalar warm    | Warm      |   83.817 / 86.028 |   83.669 / 85.786 |    16.230 / 18.143 | 40.022 / 41.539 |   12.558 / 15.128 | 13.971 / 16.192 |
|   200 | On, scalar warm     | Warm      |   83.131 / 91.752 |   82.971 / 91.549 |    16.038 / 17.624 | 40.210 / 44.606 |   12.514 / 15.399 | 14.041 / 16.092 |
|   200 | On, scalar warm+Lua | Warm      |   93.081 / 95.837 |   92.830 / 95.619 |    16.688 / 19.367 | 41.933 / 42.845 |   13.252 / 13.791 | 20.869 / 23.412 |

- **What changed:** The shared `editprocess` regex LRU eliminated `64.372 ms` (`75.25%`) at `50` turns and `249.714 ms` (`75.02%`) at `200` turns with warm scalar counts. With both caches warm, `preparing` dropped to **`21.177 ms`** (`0.68%` of the historical `+3.1 s` report) at `50` turns and **`83.131 ms`** at `200` turns; the optional Lua `onStart` worker hop added `1.319 / 1.737 ms` (`50`t) and `1.129 / 1.308 ms` (`200`t). `loadRunScope` before `preparing` measured `2.858 / 2.955 ms` (`50`t) and `9.339 / 9.641 ms` (`200`t).

### SQLite Structured Memory read projection (`readMemoryRecords`)

Fixtures: `50` turns (`10` live pages × `8` revisions, `2` trashed pages, `50` events, `12` threads / `6` open; `62,818` B history); `200` turns (`25` live pages × `24` revisions, `5` trashed pages, `150` events, `36` threads / `18` open; `471,742` B history).

| Operation                                         | 50 turns (ms) | 200 turns (ms) |
| ------------------------------------------------- | ------------: | -------------: |
| `loadRequestDb` (standalone projection)           | 0.203 / 0.270 |  0.211 / 0.281 |
| `readMemoryRecords`, `promptOnly: true` (current) | 0.752 / 0.836 |  3.450 / 3.548 |
| `readMemoryRecords`, `promptOnly: false`          | 0.837 / 0.920 |  3.976 / 4.165 |
| SQLite `json_remove(data, '$.history')` on pages  | 0.489 / 0.580 |  1.483 / 1.566 |
| History already absent from stored bodies         | 0.410 / 0.505 |  1.075 / 1.144 |

Projecting out `$.history` in SQLite saves only **`0.263 ms`** (`50`t) and **`1.967 ms`** (`200`t), and `readMemoryRecords` runs after the `memory` stage begins anyway, so no additional SQLite projection work is warranted.

## Part 2 — Concurrent vs sequential `buildMemoryCard` token counting

Fixtures offered `40` candidates / `47` distinct tokenizer calls (`100` turns) and `160` candidates / `171` calls (`1,000` turns), comparing `card.ts`'s `Promise.all` vs `for...of await` using real `o200k_base` worker calls and synthetic async tokenizers (`1 ms` / `5 ms` latency, unrestricted or capped at `8` concurrent calls):

| Tokenizer mode                     | 100t concurrent (ms) | 100t sequential (ms) | 1,000t concurrent (ms) | 1,000t sequential (ms) |
| ---------------------------------- | -------------------: | -------------------: | ---------------------: | ---------------------: |
| Local worker, cache bypass         |      12.970 / 14.017 |      13.337 / 16.798 |        41.863 / 43.647 |        44.059 / 44.416 |
| Local worker, cache on & cold      |      13.189 / 15.866 |      14.213 / 15.766 |        44.756 / 49.256 |        48.338 / 55.807 |
| Local, setting off & scalar warm   |        0.455 / 0.692 |        0.416 / 0.630 |          1.657 / 1.963 |          1.420 / 1.792 |
| Local, setting on & scalar warm    |        0.412 / 0.451 |        0.384 / 0.511 |          1.330 / 1.834 |          1.166 / 1.676 |
| Synthetic 1 ms async, unrestricted |        7.075 / 7.677 |      52.264 / 53.493 |          7.309 / 7.654 |      187.937 / 188.978 |
| Synthetic 5 ms async, unrestricted |      31.194 / 31.498 |    240.777 / 242.893 |        31.643 / 31.899 |      875.823 / 878.172 |
| Synthetic 1 ms async, cap of 8     |      12.443 / 12.915 |      51.976 / 52.706 |        29.204 / 29.640 |      187.367 / 189.533 |
| Synthetic 5 ms async, cap of 8     |      56.500 / 56.670 |    240.493 / 240.751 |      133.632 / 134.533 |      874.162 / 876.776 |

- **Conclusion:** Keep `Promise.all` in `buildMemoryCard`. Even on the single-lane local tokenizer worker it improves cold card counting by **`2.75–7.41%`** by keeping the worker queue saturated (`0.028–0.237 ms` difference when warm in memory), and yields **`4.18–27.68×`** speedups for any concurrent or async counting backend.
- **Limitations:** Synthetic chats and in-memory SQLite on one Linux host; Lua runs tested a minimal `onStart` hook rather than heavy multi-script character cards.
