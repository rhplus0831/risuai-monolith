# Chat history — 2026-11-29

What was measured: what the chat history costs on a running server, in two figures. First, how much the first pass
stores: `save/data/chat-history.sqlite` and its `-wal` against the main database, `resources.sqlite` and its WAL.
Second, the longest synchronous turn of one chat's capture. `examine` in `server/src/data/chatHistoryStore.ts` reads the
chat's message rows, its metadata fields and its structured memory pages, events and threads, cuts them into pages, and
writes the capture, all in one synchronous call. Both figures were taken for a first pass and for one capture before a
loss (`beforeLoss`), over a transcript-heavy store and over a memory-heavy one. The Chat History plan's
Limitations left both unmeasured: the turn "grows with the chat's size", once per changed chat in a pass and inside the
write a loss capture precedes, and the first pass stores "the chats' message and metadata text, and their memory records
encoded once more as JSON strings".

## How

- **Commit.** `dee4c62b4` (`git rev-parse HEAD`), with no change under `server/`, `shared/` or `src/`.
- **Machine.** One shared machine: AMD Ryzen 9 3950X, 32 logical cores, 31 GiB of memory, WSL2, Node 24.21.0. One server
  at a time. The save directories were on tmpfs (`/tmp`). Load average (1 min) was 0.18 to 0.94 during the runs.
  Seeding ran from 03:01 to 03:02, the server runs from 03:02:57 to 03:05:42, and the in-process runs at 03:04:06 and
  03:04:46, all on 2026-11-29 KST.
- **Seed.** A throwaway script wrote each store through the real store API (`createResourceStore`, `store.applyChanges`
  with `create` chat ops, `store.memory.write`) into `save/data/resources.sqlite`, before any server opened it, so the
  server started with no history file. Message text is about 2,000 bytes of pseudo-random English and Hangul words, a
  different text for every message, so no two messages share a page. Every chat has metadata fields of about 12.8 KB:
  a 1,500-byte `note`, 10 `localLore` entries of 800 bytes, and 30 `scriptstate` variables. Every `char` message carries
  a `generationInfo` (model, generation id, token counts), and every tenth `char` message 3 candidates of about 2,000
  bytes each.
- **Transcript-heavy store.** 21 characters and 201 chats: 200 chats of 200 messages, and one large chat of 20,000
  messages (49.0 MB of message rows, about 2,450 bytes a row). 60,000 messages and 146.9 MB of message rows in all; no
  structured memory. `resources.sqlite` 264,445,952 bytes.
- **Memory-heavy store.** One character and 6 chats: 5 chats of 200 messages, and one chat of 5,000 messages (12.2 MB of
  message rows) with a large structured memory: 2,000 pages, 3,000 events and 2,000 threads, 131.5 MB of stored records.
  The record sizes follow `STRUCTURED_MEMORY_LIMITS` in `shared/structuredMemory.ts`:

  | Records         | Count | Each (bytes) | Shape                                                                                                               |
  | --------------- | ----: | -----------: | ------------------------------------------------------------------------------------------------------------------- |
  | Pages           | 1,800 |      ~31,500 | 8 sections of 1,500 characters, 4 sources each, 10 history entries                                                  |
  | Pages, at limit |   200 |     ~244,000 | 32 sections of 4,000 characters (`sectionsPerPage`, `sectionBodyChars`), 60 history entries (the most)              |
  | Events          | 3,000 |       ~8,300 | an 800-character summary, 5 key lines of 300 characters, 4 state changes, 3 facts, 2 relationship shifts, 4 sources |
  | Threads         | 2,000 |         ~220 | a title and two page ids                                                                                            |

  No size was refused. The memory store's only bound on a record is its stored text, at most `MAX_READ_RESPONSE_BYTES`
  (16 MiB); the largest page was 246,234 bytes. `resources.sqlite` 162,295,808 bytes.

- **Server.** `node server/src/main.ts` bound to 127.0.0.1 on port 6481. Each run used a fresh copy of the seeded save
  directory as `RISU_SAVE_DIR` and a fresh `RISU_DIAGNOSTICS_DIR`, with a password set through `RISU_PASSWORD_SHA256`
  and no auth bypass. Every request carried a signed `risu-auth` token of a key registered through `POST /api/login`.
  The server answered 757 to 965 ms after its start. The `chatHistoryEnabled` setting was its default (on: no `ui`
  record).
- **Read.** `GET /api/test_auth`, which verifies the token and touches no store, sent every 50 ms on a fixed schedule
  (not waiting for the previous one) from the moment the measured request was sent until it answered. Every read
  answered 200 with `success`, and none failed. With about 50 reads a window, p99 is the slowest read, so it equals
  the maximum.
- **First pass.** Right after the server answered, `POST /api/chat-history/run` with an empty body. The route awaits the
  pass, so its answer time is the whole pass. The timer's own pass (two minutes after the start) and the trash purge
  (one minute) had not yet run when each run ended, 4.8 to 6.6 s after the start.
- **Before a loss.** The client sends chat ops through `POST /api/resources/batch`. On the transcript-heavy store, an
  `append` of two messages (about 1.5 KB each) to the large chat, then a `remove` of those two ids. On the memory-heavy
  store, one thread edit through `POST /api/memory/structured/:characterId/:chatId/edits` (`kind: "thread"`, state
  `done`), then a `remove` of the chat's last two messages. A `remove` of two or more ids calls `beforeChatLoss` inside
  the write transaction, and both runs wrote one `beforeLoss` capture. The time is the `remove` request's answer
  time.
- **Sizes.** `fs.statSync` of the four files after each step, and the status route's `countedBytes` and `fileBytes`.
  The server was then stopped with SIGTERM, and exited 0.
- **Three runs per store**, alternating the stores, each from a fresh copy of the seed.
- **In process.** A second script, with no server, opened a fresh copy of the same seed with `createResourceStore` and
  the history store as `server/src/app.ts` builds it (`createChatHistoryStore` on `save/data/chat-history.sqlite`
  beside the store, `createChatLossCapture` bound as `beforeChatLoss`). It timed `examine(characterId, chatId, "timed")`
  of the large chat and of the memory chat with `performance.now()` around the call. Five runs of each case.

The scripts are throwaway and are not in the repository.

## What the first pass stores

After the first pass, the history file, its WAL, and the status route's counts, against the main database. The figures
were the same in all three runs. MiB is 1,048,576 bytes.

| Store            | Captures | `chat-history.sqlite` | Its `-wal` | Counted bytes (status) | File bytes (status) | `resources.sqlite` | Its `-wal` |
| ---------------- | -------: | --------------------: | ---------: | ---------------------: | ------------------: | -----------------: | ---------: |
| Transcript-heavy |      201 |             149.0 MiB |   49.4 MiB |      149,563,146 (57%) |   208,087,768 (79%) |          252.2 MiB |          0 |
| Memory-heavy     |        6 |             144.4 MiB |  145.7 MiB |      149,965,619 (92%) |  304,120,712 (187%) |          154.8 MiB |          0 |

The percentages are of `resources.sqlite`. Counted bytes are the stored page texts (`historyPages.bytes`); file bytes are
the history file and its WAL.

- On the transcript-heavy store, the history holds 57% of the main database's size in counted bytes, close to its 146.9
  MB of message rows. The main database also holds indexes and tables a capture does not copy.
- On the memory-heavy store it holds 92%. The large chat's capture alone was 147,453,992 bytes in 813 pages: its 12.2 MB
  of messages and 131.5 MB of memory records, the memory slightly larger once encoded as JSON strings.
- The WAL keeps the size of the largest transaction it held, one capture: 49 MiB for the 20,000-message chat and 146 MiB
  for the memory chat. It stayed that size through the rest of the run, since the history connection sets no
  `journal_size_limit`, and was removed only when the server closed. After shutdown the history file was 149.4 MiB
  (transcript-heavy) and 144.6 MiB (memory-heavy), with no WAL.
- A capture before a loss added 8,157 bytes on the transcript-heavy store (the page holding the two appended messages)
  and 48,891 bytes on the memory-heavy store (the threads page and the memory manifest). Neither file grew; the WAL
  reused its space. The main database's WAL was 129 KiB and 76 KiB after those writes.
- The pass's free-space check asks, while a chat has no lineage, for `liveDatabaseBytes` (the main database with its
  WAL) plus the larger of 5% and 64 MiB: 316.2 MiB on the transcript-heavy store and 218.8 MiB on the memory-heavy one.
  The pass then wrote 198.4 MiB and 290.1 MiB (history file and WAL). On the memory-heavy store, the check asked for 71
  MiB less than the pass wrote.
- The server's resident set rose from 159 MiB to a peak (`VmHWM`) of 218 to 223 MiB on the transcript-heavy store and
  252 to 363 MiB on the memory-heavy one.

## Reads during the first pass

Each row lists three runs. "Answered during" counts reads answered before the pass's answer.

| Store            | Pass (ms)      | Captures |      Answered during | Read latency max = p99 (ms) | Longest gap between answers (ms) |
| ---------------- | -------------- | -------: | -------------------: | --------------------------: | -------------------------------: |
| Transcript-heavy | 2,361 to 2,647 |      201 | 32 to 36 of 48 to 53 |                  763 to 848 |                       795 to 878 |
| Memory-heavy     | 2,319 to 2,680 |        6 |        1 of 47 to 54 |              2,272 to 2,631 |                   2,315 to 2,674 |

- On the transcript-heavy store, the longest gap is the large chat's `examine`. The other 200 chats, the orphan marks,
  the cleanup and the vacuum took the rest of the pass, about 1.6 to 1.8 s, in turns short enough for reads to answer
  between them.
- On the memory-heavy store, the memory chat's `examine` is nearly the whole pass: one read answered before it, and the
  others waited for it.

## Reads during a capture before a loss

| Store            | `remove` answer (ms) | Read latency max = p99 (ms) | Longest gap between answers (ms) |
| ---------------- | -------------------- | --------------------------: | -------------------------------: |
| Transcript-heavy | 598 to 614           |                  560 to 577 |                       606 to 623 |
| Memory-heavy     | 1,888 to 1,965       |              1,858 to 1,937 |                   1,904 to 1,984 |

The same `remove` without the capture (measured in process, below) takes 0.2 to 0.3 ms. Nearly the whole answer time is
the capture inside the write transaction.

## The synchronous turn, in process

Five runs each; median and maximum in ms. "First" is a chat without a lineage, each run with a fresh history file.
"Second" is the next timed capture after a small change: one appended message on the large chat, one edited thread on
the memory chat. Only the last page, or the threads page and the manifest, are new.

| Case                                              | Large chat (20,000 messages), median / max | Memory chat, median / max |
| ------------------------------------------------- | -----------------------------------------: | ------------------------: |
| Bare read of the same rows, no hashing or writing |                                  194 / 223 |                 701 / 752 |
| `examine`, first capture                          |                                  720 / 763 |             2,277 / 2,294 |
| `examine`, key unchanged (`upToDate`)             |                                  0.0 / 0.2 |                 0.0 / 0.2 |
| `examine`, second capture after a small change    |                                  585 / 598 |             1,873 / 1,887 |
| `remove` of two ids, with the capture before it   |                                  587 / 589 |             1,878 / 1,908 |
| The same `remove`, no capture                     |                                  0.2 / 0.3 |                 0.3 / 0.3 |

- First captures wrote 1,264 pages and 49,031,993 bytes (large chat) and 813 pages and 147,453,992 bytes (memory chat).
  Second captures wrote 1 page of 6,109 bytes and 2 pages of 48,891 bytes.
- A second capture costs 81 to 82% of a first. `examine` reads every message and memory row again, serializes, cuts and
  hashes all of them, and offers every page to the history file (`INSERT OR IGNORE`), though only the new ones are written. What shrinks is
  the write.
- The bare read is a part of the turn: 27% of the large chat's first capture, 31% of the memory chat's.
- For the memory chat, each `remove` came after two appended messages and one thread edit; on the server, after the
  thread edit alone. The figures agree.
- The server's figures confirm these: the longest gap of a first pass was 795 to 878 ms against an in-process turn of
  715 to 763 ms, and 2,315 to 2,674 ms against 2,221 to 2,294 ms.

## Reading

Every measured capture of a large chat exceeded 100 ms, in both stores and in both cases:

| Turn                                    | Transcript-heavy (max)                | Memory-heavy (max)                          |
| --------------------------------------- | ------------------------------------- | ------------------------------------------- |
| First capture, in process               | 763 ms, 663 ms over                   | 2,294 ms, 2,194 ms over                     |
| First pass, longest read gap on server  | 878 ms, 778 ms over                   | 2,674 ms, 2,574 ms over                     |
| Capture before a loss, in process       | 598 ms (`remove` 589 ms), 498 ms over | 1,887 ms (`remove` 1,908 ms), 1,808 ms over |
| Capture before a loss, longest read gap | 623 ms, 523 ms over                   | 1,984 ms, 1,884 ms over                     |

While a large chat is captured, the server answers nothing else: 0.6 to 0.9 s for a 20,000-message chat and 1.9 to 2.7
s for a chat with 131 MB of structured memory. A capture before a loss holds the user's own write for that long; a
character's delete, which captures each of its chats, would hold it once per chat (not measured). A small change does not make the next capture cheap, since the turn reads and
hashes the whole chat each time. Only an unchanged key (`upToDate`) is free.

On storage, the first pass adds about 57% of the main database on a transcript-heavy store and about 92% on a
memory-heavy one. While the server runs, the history's WAL adds as much again as the largest single capture: up to 187%
of the main database in total on the memory-heavy store. That is more than the pass's free-space check asked for there.
