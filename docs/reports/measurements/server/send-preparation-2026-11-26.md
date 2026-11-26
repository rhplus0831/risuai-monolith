# Send preparation — 2026-11-26

What was measured: where a send's time goes before its model request. First on the Structured Memory fixtures, as a
re-run of the send section of the [2026-11-03 evaluation](structured-memory-2026-11-03.md). Then on one long real chat
on its own server, with `util/sendProbe.mjs`, with Tokenizer Caching off (as stored) and on.

## How

- **Commit.** `9a03c3133` for both parts.
- **Fixtures.** `node util/memoryEval.mjs --section send --lang ko,en --turns 100,1000`. WSL2 on Linux 6.18, 32
  logical CPUs, Node 24.21.0, SQLite 3.53.4, temp dir on tmpfs, seven repeats, seed 1. Load average 0.00 at the start.
  The in-thread tokenizer set, as the evaluation always uses (no worker round trips).
- **Real chat.** A Windows 10.0.26300 server with 24 logical CPUs and Node 24.20.0, while the server itself ran.
  `node util/sendProbe.mjs --save save --character <id> --chat <id>`, once as stored and once with
  `--tokenizer-caching on`. Each probe run made a backup copy of the save, started the server in process on the copy,
  and ran the chat's `preview` job five times and once more under the CPU profiler. `--network embeddings`: the
  embedding requests went to the provider; no model request left the process. The worker tokenizers, as the server
  runs them.
- **The chat.** 384 messages, 7,007,824 bytes of stored message rows (about 18 KB each); Structured Memory with 191
  events, 18 pages, 101 threads, 200 runs and 7 chapters; 10,351 rows in the vector cache; embedding model
  `voyageContext4`; about 106,000 input tokens per request.

## Fixtures, warm cache

| Fixture | `readMemoryRecords` | `selectMemory` | Token counting busy, calls | `cache.get` | Longest stall |
| ------- | ------------------: | -------------: | -------------------------: | ----------: | ------------: |
| ko-1000 |               34 ms |     548–575 ms |    358–384 ms, 2,454–2,600 |       3,939 |    595–626 ms |
| en-1000 |            24–25 ms |     504–551 ms |    334–365 ms, 2,456–2,602 |       3,905 |    540–587 ms |
| ko-100  |                4 ms |      93–107 ms |          70–79 ms, 433–472 |         455 |    104–113 ms |
| en-100  |                3 ms |      92–127 ms |          71–99 ms, 431–580 |         451 |     98–133 ms |

Each range is the control query and the query that opens the events lane.

- `selectMemory` is about where it was on 2026-11-03 (543–584 ms in Korean, 520–550 ms in English at 1,000 turns).
  About two thirds is token counting. The recent timeline added 350 to 500 counts a send since then (about 2,100
  then).
- The vector cache reads are still about a quarter: about 140 ms for the 3,939 reads at 1,000 turns (4,000 fresh
  reads take 146 ms). The evaluation's `addText` column now shows about 1.5 ms, because selection reads the cache
  through `loadCachedDocuments`, which the column does not time.
- The quadratic scan in `addText` is gone: 8,000 texts take 287 ms of cache reads alone and 301 ms through `addText`,
  where 2026-11-03 had 285 and 517 ms.
- `readMemoryRecords` read 34 and 25 ms against 64 and 44 ms then. This machine has 32 CPUs where that one had 24, so
  the difference is not attributed to the code.

## Real chat

The stage timings the server stored with the chat's 20 newest replies (stage1: assembly before the memory step;
stage2: the memory step; stage3: the model request until the reply ended, streaming included; stage4: after the
reply):

|        | stage1 | stage2 | stage3 | stage4 | stage1 + 2 |
| ------ | -----: | -----: | -----: | -----: | ---------: |
| median |  5.9 s |  5.4 s |  137 s |   1 ms |     11.5 s |
| max    | 37.2 s |  8.6 s |  211 s |   3 ms |     43.1 s |

The probe's preview, warm runs 2 to 5 (median) and the cold first run:

|                                   | Caching off | Caching on |
| --------------------------------- | ----------: | ---------: |
| Wall, run 1 (cold)                |      12.8 s |      9.5 s |
| Wall, warm median                 |      12.5 s |      2.9 s |
| Token counting busy, warm (1,413) |       9.4 s |      78 ms |
| Script workers busy, warm (772)   |       2.8 s |      2.6 s |
| `structuredMemoryStep`, profiled  |       6.5 s |     632 ms |
| Main thread idle, profiled        |      10.4 s |     343 ms |
| Vector cache reads, warm (1,106)  |      273 ms |     262 ms |

- The probe's 12.5 s matches the stored stage1 + 2 of 11.5 s; the probe also counts the formatting and final recount
  that no stage holds.
- With caching off, the main thread waits on the tokenizer worker for most of the send: about 6.6 ms a count of these
  long messages. Assembly counts every history entry, and the memory step counts the entries that leave the prompt
  again.
- With caching on, the 1,413 counts of a send fit the 1,500-entry cache (`TOKEN_CACHE_SIZE`, `server/src/prompt/tokens.ts`)
  and almost all hit from the second send on. Even the cold send repeats counts within itself: its memory step fell
  from 5.6 to 2.1 s.
- What is left with caching on is mostly the script workers: one awaited `scripts.process(..., "editprocess")` per
  history message in `assemblePrompt`, about 3.4 ms a call, 2.6 of the 2.9 s. CBS on the main thread (`parseText`,
  `risuChatParser`) takes about 1 s of CPU and partly overlaps it.
- Voyage answered the query embedding in about 0.3 to 0.4 s on the first run; later previews hit the query cache, a
  real send changes its query every time.

## Limitations

- One real chat on one machine, while its server ran on the same machine.
- A preview, not a send: a send also runs the input stage, plans the writer's hand-off, appends the user message and
  embeds a new query.
- The stored 37.2 s stage1 (one reply) is not explained: the probe's cold run took 12.8 s.
- With caching on, the probe's stage columns stayed empty: its 1 ms stage poll got no turn while the memory step ran.
  The profiled span stands in for it.
