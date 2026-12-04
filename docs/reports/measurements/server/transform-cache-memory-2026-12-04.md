# Transform cache heap and eviction calibration — 2026-12-04

Measured 2026-12-04 on `dev` at `ea831437b`, Node `24.21.0` (V8 `13.6`), AMD Ryzen 9 3950X, running `server/src/prompt/transformCache.ts` under `--expose-gc` (median of 5 `process.memoryUsage().heapUsed` deltas with 3 explicit GCs before and after filling an otherwise empty cache).

Goal: resolve the backlog note on `server/src/prompt/transformCache.ts` `sizeOf` under-counting UTF-16 V8 strings and omitting map/variant keys and emotion objects, and calibrate default limits (`entries`, `bytes`, `entryBytes`) for multi-chat switching.

## Single-size and mixed-size heap vs accounted charge

Single-size batches used `384` entries (`3.5 KiB` and `15 KiB` UTF-8) and `192` entries (`100 KiB` UTF-8); mixed batches used `64` entries of each size. Korean strings had `1,454`, `6,200`, and `41,276` UTF-16 code units at those UTF-8 sizes. `ReadGuard` used `20` or `80` `scriptstate` keys, `2` global keys, plus transcript, viewport, and language digests, with `0` or `4` emotions.

Each cell shows **measured retained heap / pre-fix `sizeOf` / UTF-16 calibrated `sizeOf`** in bytes:

| Text KiB | Keys / Emotions | ASCII                                | Korean                               |
| -------- | --------------: | ------------------------------------ | ------------------------------------ |
| 3.5      |          20 / 0 | 3,085,936 / 3,331,968 / 5,707,776    | 2,824,960 / 3,331,968 / 4,073,472    |
| 3.5      |          20 / 4 | 3,417,632 / 3,460,552 / 6,144,000    | 3,153,704 / 3,460,552 / 4,509,696    |
| 3.5      |          80 / 0 | 6,588,056 / 7,755,648 / 12,158,976   | 6,327,040 / 7,755,648 / 10,524,672   |
| 3.5      |          80 / 4 | 6,913,616 / 7,884,232 / 12,595,200   | 6,655,568 / 7,884,232 / 10,960,896   |
| 15       |          20 / 0 | 7,607,920 / 7,853,952 / 14,751,744   | 6,458,864 / 7,853,952 / 7,716,864    |
| 15       |          20 / 4 | 7,933,520 / 7,982,536 / 15,187,968   | 6,796,880 / 7,982,536 / 8,153,088    |
| 15       |          80 / 0 | 11,110,008 / 12,277,632 / 21,202,944 | 9,960,944 / 12,277,632 / 14,168,064  |
| 15       |          80 / 4 | 11,388,240 / 12,406,216 / 21,639,168 | 10,250,192 / 12,406,216 / 14,604,288 |
| 100      |          20 / 0 | 20,515,672 / 20,638,656 / 40,799,232 | 16,622,288 / 20,638,656 / 17,327,616 |
| 100      |          20 / 4 | 20,678,456 / 20,702,728 / 41,017,344 | 16,867,640 / 20,702,728 / 17,545,728 |
| 100      |          80 / 0 | 22,266,712 / 22,850,496 / 44,024,832 | 18,373,496 / 22,850,496 / 20,553,216 |
| 100      |          80 / 4 | 22,407,736 / 22,914,568 / 44,242,944 | 18,618,680 / 22,914,568 / 20,771,328 |
| Mixed    |          20 / 0 | 8,620,888 / 8,743,872 / 17,009,664   | 7,035,600 / 8,743,872 / 7,740,928    |
| Mixed    |          20 / 4 | 8,783,672 / 8,807,944 / 17,227,776   | 7,280,952 / 8,807,944 / 7,959,040    |
| Mixed    |          80 / 0 | 10,371,928 / 10,955,712 / 20,235,264 | 8,786,640 / 10,955,712 / 10,966,528  |
| Mixed    |          80 / 4 | 10,534,712 / 11,019,784 / 20,453,376 | 9,031,992 / 11,019,784 / 11,184,640  |

- **Two-byte V8 string widening control:** With `100 KiB` of mostly ASCII text plus a single Hangul character (`20` keys, `4` emotions), `192` entries retained **`40,332,392` bytes** of heap against **`20,702,728` bytes** pre-fix charge (**`1.948×`** undercount). The UTF-16 formula charged **`41,017,344` bytes** (**`+1.70%`** above measured heap).
- **Calibrated formula** (landed in `985f02fef`):
  - `align8(n) = 8 * ceil(n / 8)`, `S(s) = !s ? 0 : align8(16 + 2 * s.length)`, `A(n) = n > 0 ? 48 + 8 * n : 32`.
  - `K(keys)` is `S(keys)` for a whole-map string digest or `A(keys.length) + sum(64 + S(k) + S(digest))` for pair arrays (`+151.98` measured heap bytes per shared-key pair).
  - Entry size includes `416` (entry/wrapper/guard shell + map/set share), `S(stableKey)`, `S(variantKey)`, `S(entry.key)`, `S(entry.text)`, environment digests, `K(scriptstate)`, `K(globals)`, `A(emotions.length)`, and `72 + S(name) + S(image)` per emotion. The separate `MAX_GENERATIONS = 4096` map retained `447,304` bytes in its own control.

## Multi-chat switching benchmark (`30` mixed Korean messages per chat)

Each chat used `20 × 3 KiB`, `6 × 3.5 KiB`, `3 × 15 KiB`, and `1 × 100 KiB` Korean messages (every 5th with `80` keys, others `20`; every 3rd with `4` emotions). Chats filled in order and were revisited in the same order or reverse order.

| Limits / charge                  | Chats | Resident | Charged (B) |   Heap (B) | Same-order hit / evict | Reverse hit |
| -------------------------------- | ----: | -------: | ----------: | ---------: | ---------------------: | ----------: |
| Pre-fix `512 / 16 MiB / 512 KiB` |    17 |      510 |   7,762,718 |  4,962,160 |              100% / 0% |        100% |
| Pre-fix `512 / 16 MiB / 512 KiB` |    34 |      512 |   7,902,584 |  5,107,288 |              0% / 100% |         50% |
| Pre-fix `512 / 16 MiB / 512 KiB` |    68 |      512 |   7,902,584 |  5,084,784 |              0% / 100% |         25% |
| UTF-16 `2,048 / 32 MiB / 1 MiB`  |    17 |      510 |   9,013,128 |  4,956,320 |              100% / 0% |        100% |
| UTF-16 `2,048 / 32 MiB / 1 MiB`  |    34 |    1,020 |  18,026,256 |  9,994,952 |              100% / 0% |        100% |
| UTF-16 `2,048 / 32 MiB / 1 MiB`  |    68 |    1,893 |  33,549,968 | 18,789,792 |              0% / 100% |     92.647% |
| UTF-16 `2,048 / 48 MiB / 1 MiB`  |    68 |    2,040 |  36,052,512 | 20,072,240 |              100% / 0% |        100% |

At **40 MiB (`41,943,040` bytes)** with **2,048 entries** and **1 MiB (`1,048,576` bytes)** per entry:

- All `2,040` mixed entries across `68` chats stayed resident (`0` evictions, `100%` hit rate in both revisit directions, `36,052,512` B charged, **`20,082,128` B measured heap**, `5,890,528` B headroom).
- At the `1 MiB` entry cap (`80` keys, `4` emotions), the cache admits `511,472` UTF-16 code units (`511,472` ASCII B ≈ `525,923` B heap/entry; `1,269,186` Korean UTF-8 B ≈ `1,037,395` B heap/entry).
- Guard-heavy synthetic `3 KiB` runs (`80` keys on every message) capped cleanly at `1,532` entries and `14,803,136` heap bytes under the `40 MiB` bound.

## Adopted defaults and limitations

- `server/src/prompt/transformCache.ts` (`985f02fef`) adopts the UTF-16 key-inclusive `sizeOf` formula and defaults `entries = 2048`, `bytes = 40 * 1024 * 1024`, `entryBytes = 1024 * 1024`.
- **Limitations:** V8 representation details (1-byte Latin-1 strings vs 2-byte strings, shared keys, ropes) make heap deltas workload-dependent; charging `2 * length` avoids under-counting worst-case 2-byte strings while conservatively over-charging pure ASCII by up to ~2×.
