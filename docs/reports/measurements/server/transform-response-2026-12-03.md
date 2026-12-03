# Transform response compression and cache-key baseline

Measured 2026-12-03 at `ff41c59f5` with slice 1 of the
[Transform Cache Stability and Compression plan](../../../plan/transform-cache-stability.md) applied (the transform
routes answer 200 through `compressedJson` and every answer is `no-store`), Node v24.21.0. The conclusion is in
[server generation](../../../structure/server-generation.md#transform-translation-and-memory-routes).

## Command and fixture

A throwaway driver, not committed, built on the boot and authentication of `util/playwright/measureTransformLua.mjs`:
the server runs in process (`createServerContext`) and every request goes through `app.request`, so the time is the
server's own, without TCP or a browser. The fixture is one character and one chat of 30 messages of 3,072 source bytes
each, with two display regex scripts and one module whose Lua `editDisplay` edits the text. Each request asks for all
30 messages (`editdisplay`).

Server wait is the time `app.request` takes to return the response. The first request includes the Lua workers'
start. The warm rows are medians of nine requests per encoding, interleaved. The identity rows are what the routes sent
before this slice, since compression changes only the encoding of the same JSON text.

## Result

| 30-target request                | Server wait | Response body | `cached` per result |
| -------------------------------- | ----------: | ------------: | ------------------- |
| First, identity                  |   306.06 ms |      97,865 B | 30 `false`          |
| First identical repeat, identity |     3.73 ms |      97,835 B | 30 `true`           |
| Warm, identity                   |     2.43 ms |      97,835 B | 30 `true`           |
| Warm, `zstd`                     |     3.12 ms |      10,559 B | 30 `true`           |
| Warm, `gzip`                     |     3.00 ms |      12,246 B | 30 `true`           |

`zstd` level 1 sends 10.8% of the identity bytes and `gzip` level 1 12.5%, for 0.6 to 0.7 ms of compression on a warm
hit. The repeat bytes differ from the first answer by the `cached` flags' text.

## Which key component changes

The driver primed the chat through the two-call path with a simulated tab handler (30 results, `cached: false`), then
sent three variants of the same request for the unchanged chat, with temporary logging of the components the service
hashes into its cache key (removed afterwards).

| Variant against the primed request         | Changed key component | Result keys changed | `cached` per result |
| ------------------------------------------ | --------------------- | ------------------: | ------------------- |
| Identical repeat                           | none                  |             0 of 30 | 30 `true`           |
| Simulated reload: a new `handlers` nonce   | `handlers`            |            30 of 30 | 30 `false`          |
| `client.viewport` from 1280×800 to 960×800 | `client.viewport`     |            30 of 30 | 30 `false`          |

An unchanged request hits for every message. A reload with display handlers registered misses for every message
because the tab's per-document nonce is part of `handlers` (the plan's D2), and any viewport change misses for every
message though no script here reads the viewport (D4). This synthetic run shows only the inputs it varied: it does not
show which input changed in the owner's own `open chat → home → reload → reopen` observation, which stays a manual
check.
