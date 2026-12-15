# Structured Memory evaluation fixtures

What is here measures the read path of Structured Memory over records a scripted writer produced from
a deterministic chat, and the token shape of writing and reading beside HypaV3 on the same chat. The
writer behind the records is a script that answers each window with the story's own plan, and the
embedding is a lexical hash of a text's terms. So every figure here is a pipeline check: it says how
admission, retrieval, the card, and the budget treat known-good records. It says nothing about what a
model would record or recall, and no figure from here is a recall figure. A real-model comparison is
the export and the rubric below, graded by a person.

## Files

- `story.ts`: the generator. `generateStory({ language, turns, seed })` gives a chat of `turns` turns
  over a cast of ten, six places, and eight items, each turn's scripted analysis answer and page
  patches (pages named by title), the final scene's attendance, and the labelled probes. A reply
  holds its beat's key sentence and two detail lines verbatim; the answer quotes those three as its
  key lines, no quoted line repeats across turns, and the summary is a sentence in other words, so an
  event embeds four texts as a real writer's would. Pure and seeded: its own PRNG, no clock, no random ids. Twenty turns is the least a story holds every beat
  the probes need. Nothing generated is committed; the word lists and the rules are the fixture.
- `scriptedWriter.ts` supplies two upstreams. `createScriptedChat` recognizes analysis, patch,
  compaction and HypaV3 summary requests by their frames. Analysis must include the reply and each
  message's text under its own ID. The writer can omit the user message. Patch requests must show
  the admitted event and compaction requests the section body the script wrote. The embedding
  upstream (`createScriptedEmbeddings`, `lexicalEmbedding`) uses a normalized, signed 256-slot hash
  of `lexicalTerms`. Both record what they were asked.
- `harness.ts`: `createFixture` puts the story's chat in a real resource store on a temp dir, with the
  real request layer, embeddings over a real vector cache (wrapped only to count reads), the token
  counter over injected tokenizers, and the real memory task service. `rebuild` records the chat
  through the real rebuild run (one-turn windows, the chain of tasks, the swap); `summarize` is the
  HypaV3 side through the real hand-off until the lookahead plan settles; `send` is
  `readMemoryRecords` plus `selectMemory` over the stored chat and one in-memory user message (under
  HypaV3, `prepareHypaV3` plus `selectHypaV3`, select only). A send may take its own `maxContext` and a
  patch over the preset's settings (`structured` merged one level deep) for that selection alone, so one
  rebuild serves several budgets; with `diagnostics` it also lists the events lane's candidates.
  `applySetup` retracts an event through the event repair, edits a message through `applyChanges`, or
  hides a page. `createStubTokenizers`
  gives a deterministic count for a gate; the tool injects the real tokenizers.
- `evaluate.ts` scores probes and builds the ledger. `resolveLabel` matches `event:<turn>` by the
  reply's message ID in an event's sources and `page:<title>` by exact title. A
  `thread-at:<turn>:<title>` label requires both the title and the opening event for that turn
  (`openedBy`). An older `thread:<title>` label matches a unique title exactly, including a
  numeric prefix. For example, `thread:7: A promise` names the thread titled `7: A promise`.
  `scoreProbe` scores the manifest and card text.
  `summarizeScores` gives the rates per kind over distinct records. `writerLedger`, `sendLedger`,
  `analysisOverhead`, and `analysisSlotSizes` count the captured calls and sends with any counter.
- `measure.ts`: the measurements that need no story: cache reads beside `addText`, checkpoint saves
  with a replayed attribution, the health read over many events and runs, and the revisions route
  under the real limiter on a listening server.
- `cacheDiagnostics.ts` turns an assembled prompt into simulated Anthropic and OpenAI request bodies
  and estimates a request's cache read, write and cost against an earlier one
  (`comparePromptRequests`). Anthropic reads up to a breakpoint both requests share, or with
  `anthropicLookbackBlocks` (the provider's 20 blocks) also from an earlier breakpoint the new
  markers have moved past. `createPromptCachePool` keeps every request of a conversation as an entry
  until it was last used a provider lifetime ago, and reads each new request from the best live one.
- `cacheReplay.ts`: `runCacheReplay` advances the story turn by turn through the real store, writer
  and `assemblePrompt` and compares each send with the one before. Its stubs give no lorebook entries
  and identity CBS. `createReplayWorld` and `assembleReplayTurn` are the setup and one send, shared
  with the lore replay.
- `loreReplay.ts`: `runLoreReplay` replays the same story with a lorebook (`generateStoryLorebook`:
  three always-active entries, one keyword entry every reply names, one per cast member, place and
  item) through real activation, real CBS and the lore snapshot store, once per lane: a
  `loreCacheMode` (off, `split`, `snapshot`, and `snapshot` forcing a rebuild on every K-th send
  since its last one),
  each with its own memory placement store, lore snapshot store, chat variables and cache pools, over
  the same turns and the same writer records. It can run without Structured Memory, in sessions with
  pauses, with lorebook edits and with a generated description (`generateStoryDescription`).
- `util/memoryEval.mjs` (repository root): the tool that runs the sections and prints the tables.

## What the probes check

Each probe is one send: the whole stored chat plus one new user message, at the story's real final
scene, whose last turns are neutral small talk so that no tail text opens a lane by itself.

- `needed`: the named records must be in the selection manifest. The design's lanes find an event
  by its text (the query mirrors the event's own sentence, with a cue that reads as past), a page by
  its name in the query, a thread by its parties being on stage.
- `mustNotLeak`: a quarrel retracted through the event repair, a find whose reply was edited after
  recording (reconciliation reads the event stale), and a place's page set to `never`. The record
  must be absent from the manifest. Its raw message may stay in the prompt by design, so no text
  absence is checked.
- `knowledge`: a secret told by one character to another; a third is on stage. That character's page
  line in the card must hold the fact only after `does not know:`.
- `comparison`: where an item was hidden and where it was found later: two events, both needed, and
  the rate of comparisons with every part present.
- `unanswerable`: a question about something that never happened, with labelled real events sharing
  a word with it (the silver flute beside the asked silver violin). The score is how many distractors
  were selected, reported as is; lanes opening is not a failure. A second probe repeats nothing and
  shows what the lanes select on their own.

Capture is needed records found over distinct needed records, exclusion forbidden records absent over
distinct forbidden records, both over the manifest (`selected.items`, none of them verified by a final
prompt). A label that names no record throws: it is a fixture error, never a miss.

The `needed-thread` probe asks about the promise made at the start of the final scene. In the
1,000-turn English story with seed 16, `thread-at:997:Nessa's promise to Pell` names that promise.
Selecting only the earlier promise with the same title from turn 993 misses it. When comparing with
older scores based on title alone, rerun the probe if multiple open threads shared the title.

## Running

```
node util/memoryEval.mjs [--lang ko,en] [--turns 100,1000] [--seed N] [--dir path]
                         [--section eval,ledger,send,checkpoint,estimate,health,rate,cache,lore]
                         [--json file] [--export dir] [--repeat N] [--max-context N]
                         [--lore-scenarios name,...] [--lore-description N]
```

The default sections are all but `rate`, `cache` and `lore`. `rate` runs six cases of 65 s of real
time on a listening server; `cache` and `lore` are the prompt-cache replays. Each must be asked for. Each section prints its conditions (Node and SQLite versions, tokenizer
families, the file system of `--dir`, the repeat count). `--repeat` defaults to 7 and must be a
positive safe integer. `--max-context` (default 16384) sets the context for the send and writer.
Both algorithms reserve a fifth of it for memory. A 100-turn English chat fits the default context,
so HypaV3 summarizes nothing there and the ledger compares at 1,000 turns.
`--json` keeps the raw values. The run exits
non-zero on a window that did not record, a label that resolves to no record, or a scripted request
the story did not expect. Temp databases go under `--dir` (default the OS temp dir) and are removed.

- `eval`: the probe table and the rates per kind, with whether the events lane opened and why, and
  the best lexical cosine between the query and the records it mirrors. The lanes column splits flow
  items by reason (`timeline` for a full line, `recent` for a title); capture counts either, and
  capture beyond titles leaves out a record selected by its title alone.
- `ledger` compares the writer's analysis, patch and compaction token counts with HypaV3's summary
  calls on the same chat in a second store. For each tokenizer family it also reports each send's
  card tokens and raw history. Both algorithms count every retained non-card entry, including
  older uncovered turns that fit outside the protected window. Earlier Structured Memory ledgers
  counted only protected entries, so rerun those comparisons when extra history fits.
  Both algorithms share `maxContext` and the memory budget, with no random lane. HypaV3 summaries
  take a fixed share of their window, so this comparison measures token use only.
  For the recent timeline rows the tool sends every probe again at 16,384 and 32,768 tokens of
  context (memory a fifth) and at a memory maximum of 50,000 (tokens mode, 131,072 of context), each
  under the default `auto` split and under "before" (`manual`, flow target 0, pages 2,000, events
  1,500, evidence 700, threads 300: the title-only card). Per lane target and spend, the events the
  flow run holds in full (`timeline` items) and the titles after it (`recent`), the card's tokens, and
  `selectMemory`'s time and `tokenizeChat` calls, as medians; then, summed over the probes, the events
  lane's candidates the run already held and the pages "before" selected that the timeline did not,
  with those on stage counted apart.
- `send`: `readMemoryRecords` and `selectMemory` timed apart, with the nested `addText` shown as "of
  which" (the prototype method is timed while it runs as it is), cache keys requested, the selection's
  own `tokenizeChat` calls and busy time (the tokenizer the send gets is wrapped to count, overlapping
  calls counted once, nothing else changes), the longest gap between two `setImmediate` ticks during
  the send (how long the thread was held), and the writer task's combined read of citations and repair
  marks (`planningMs`), timed separately. Then it measures cache reads alone beside `addText`
  over 1k to 8k warm texts with a fresh processor per pass and the clock advanced 61 seconds before
  each read and each `addText` so both include overdue touches. The scripted embedding answers without
  real I/O, so a production send yields once more, at the query's embedding call, than this one.
- `checkpoint` times two real saves on the fixture's records and on 2,000 synthetic runs of 32 KiB,
  with journal and synchronous modes reported. A separate scratch-table replay estimates the cost
  of page work for messages and all memory record kinds, with its residual shown separately. Earlier
  replays omitted fact rows, so rerun both sides when comparing byte counts or page totals for chats
  with facts.
- `estimate`: the cost preview (`memoryWorkCost`, bytes over three plus a constant per call) against
  the analysis calls' actual input under each family, the patch and compaction calls listed beside
  and never counted against it, the per-call overhead over the window's raw text for the first and
  last tenth of the calls with the slot sizes, and the window text's bytes per token.
- `health`: `readHealth` under the round budget over one chat with 1k, 5k, and 20k events, larger
  event bodies, 1k to 20k runs, 64 chats of 1k events, and 64 chats of 5k events and 5k runs, each
  in its own store, with the store's setup time beside (it is said so when it passes a minute).
- `rate`: a real server with the default limits on loopback; a serial walker that calls the revisions
  route for one chat whenever that chat settled two seconds or more ago, 60, 70, and 200 chats, 200
  with 40 ms after each call, 200 with a resource read before each call, and 60 beside a neighbour
  route on the same limiter. The client code does not run; the walker only reproduces its window.
- `cache`: `runCacheReplay` per language and turn count, each send against the one before (no cache
  lifetime, no lookback). `--replay-start`, `--replay-turns` and `--memory-max` narrow it.
- `lore`: `runLoreReplay` per language and turn count, with the default template (`prebuiltPresets`
  "Default Prompt"), five lanes and a cache lifetime of five minutes, both assumed and simulated.
  `--lore-scenarios` picks from `sessions` (ten turns 30 s apart, then ten minutes of pause), `long`
  (30 s apart throughout), their `-nomem` forms without Structured Memory, `heavy` and `heavy-nomem`
  (a lore budget at the lower quartile of what the turns would use), `edits` (a comment-only edit of
  an always-active entry, twice) and `long-deep` and `long-nomem-deep` (scan depth 20 instead of 5).
  `--lore-description` sets the description's size (default 1,500 tokens; 0 for none). With
  Structured Memory on, the record ids are random, so figures move slightly between runs; the lanes
  of one run share the same records.
- `--export dir` writes, per language and turn count, a `risuChat` version 2 file the app imports and
  a `probes.json` with the queries, labels, setups (each with its `target`: the turn, its event's
  title, and the reply's message id, or the page's title, and for an edit the text to write), and a
  rubric.

## The real-model comparison

The export is the recipe's input. Import the chat into a character named as in `probes.json`, with
its greeting as the first message, once per algorithm from the same baseline; let each algorithm build
its own memory with the real model and wait for the writer or the summaries to settle; then send each
probe from a fresh branch of that chat, never one after another in one branch, and grade the reply
by the rubric. A figure from that run is quoted with the model and the embedding model named, and
the token use of each arm beside it. The fixtures here cannot stand in for it.

## Differences from a live chat

The rebuild drives the writer: `manual: true`, staged tables and a swap, no receipts on messages, no
pause, and every window one turn. The probe's user message is kept in memory and never stored. The
HypaV3 side runs the real hand-off, with the preset pinned (`PINNED_PRESET` in `harness.ts`).

## Sizes

The generated data is not committed; `storySizes` reports a story's message count, message bytes, and
JSON bytes, and the tool prints them for each fixture it builds.
