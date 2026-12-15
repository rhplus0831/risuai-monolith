# Lorebook prompt cache replay (2026-12-16)

What the lorebook prompt-cache modes cost on the deterministic fixture chat: the setting off, `split` and `snapshot`,
replayed over the same turns and estimated for Anthropic and OpenAI request bodies. It answers the three questions of
the [Lorebook Prompt Cache plan](../../../plan/lorebook-prompt-cache.md) (D6 and slice 4): does `snapshot` beat `split`
on a lore-heavy chat, would a long session gain from rebuilding the card for cost alone, and what an identity-only edit
of an always-active entry costs.

**No figure here is a provider's bill.** The requests are simulated bodies priced with the app's own table; the writer
is scripted and the replies are short. The figures compare modes on one chat; they do not say what a real chat costs.

## Conditions

- Machine: WSL2 on an AMD Ryzen 9 3950X (32 logical CPUs), Node 24.21.0, SQLite 3.53.4, temp dir on ext4. One machine
  other sessions share; only the run times depend on it.
- Harness: `runLoreReplay` (`server/src/tests/fixtures/memory/structured/loreReplay.ts`) of the commit that adds this
  report, on `82540a0a9`. One replay holds every mode as a lane: one store and one Structured Memory writer pass per
  turn, and per lane its own memory placement store, lore snapshot store (committed at the send's own time, as the
  runner commits at the request's start), chat variables and provider caches. The lanes saw the same active entries and
  the same memory records on every turn of every run.
- Chat: the fixture story, 100 turns, English and Korean, seeds 1, 2 and 3. A scene changes every few turns. The
  template is the built-in "Default Prompt" (`prebuiltPresets.OAI2`), with automatic cache points on and a context of
  131,072 tokens. The character has a generated description of about 1,500 tokens (1,502 to 1,531 counted with the
  `claude` family).
- Lorebook (`generateStoryLorebook`): 28 entries, all at insert order 100. Three always-active entries (282 `claude`
  tokens in English, 693 in Korean), one keyword entry whose key every reply holds, and 24 keyword entries, one per cast
  member, place and item, keyed by its name. No text holds another entry's key, so nothing activates by recursion.
- Lore settings: budget 8,000 and scan depth 5 (the product's defaults). `heavy` sets the budget at the lower quartile
  of what each turn would use with nothing left out (English 956 to 967, Korean 1,426 to 1,462), so the budget leaves an
  entry out on 72 to 74 of 100 sends. `-deep` sets the scan depth to 20. The replay is a chat with the lore budget
  warning off (`loreBudgetStop`); with the warning on, the default, the `heavy` sends would stop and ask.
- Time: 30 s between turns. `sessions`: ten turns, then a pause of ten minutes. The app's assumed lifetime and the
  simulated provider lifetime are both five minutes, so the assumption is always right here.
- Providers (`cacheDiagnostics.ts`): `claude-sonnet-4-5` and `gpt-4.1` at the app's prices (`shared/llm/pricing.ts`,
  five-minute write price). Every request stays a cache entry until it was last used five minutes ago, and each new
  request reads from the best live one. Anthropic reads up to an earlier request's breakpoint that the new request
  reaches within 20 content blocks back from one of its own breakpoints; OpenAI reads the shared leading tokens. Both
  need the model's minimum cacheable prefix. Costs are input only: no output, no tools.
- Lanes: off, `split`, `snapshot`, and two `snapshot` lanes that force a rebuild for cost alone on every 10th and every
  25th send since their last rebuild. A forced send hands the lore placement an assumed lifetime of 1 ms, so assembly
  takes its real `expired` rebuild while the simulated cache is still warm.

Run it again with (one run per seed; each language and seed takes about 90 s):

```bash
node util/memoryEval.mjs --lang en,ko --turns 100 --seed 1 --section lore
```

`--json file` keeps every turn. Structured Memory gives its records random ids, so a rerun moves the memory scenarios'
figures slightly; the lanes of one run share the same records.

### How the entries came and went

The same in both languages: the story's scene plan does not depend on the language. Ranges are over the seeds.

| Scenarios     | Keyword entries active per send | Sends with a change (of 99) | Median run of an entry |
| ------------- | ------------------------------- | --------------------------- | ---------------------- |
| scan depth 5  | 5.8 to 5.9                      | 91 to 96                    | 2 sends                |
| `heavy`       | 4.7 to 4.8                      | 77 to 86                    | 2 sends                |
| scan depth 20 | 12.5 to 13.8                    | 68 to 74                    | 14 to 15 sends         |

At depth 5 an entry stays about one scene. Structured Memory keeps a window of raw history (93 of 100 sends hold part of
it) and rebuilds its long-term prefix 12 times in 100 sends, 18 with pauses.

## Input cost per mode

Mean total over the three seeds, 100 sends each, with the difference from `split`. "every 10" and "every 25" are the
forced-rebuild `snapshot` lanes. A memory scenario's lanes equal plain `snapshot` where its own rebuilds come before the
10th reuse.

English, Anthropic:

| Scenario          | off            | split  | snapshot      | every 10       | every 25       |
| ----------------- | -------------- | ------ | ------------- | -------------- | -------------- |
| `sessions`        | $2.482 (+91%)  | $1.300 | $1.327 (+2%)  | $1.327 (+2%)   | $1.327 (+2%)   |
| `long`            | $2.476 (+105%) | $1.206 | $1.243 (+3%)  | $1.243 (+3%)   | $1.243 (+3%)   |
| `sessions-nomem`  | $3.361 (+312%) | $0.816 | $0.766 (-6%)  | $0.766 (-6%)   | $0.766 (-6%)   |
| `long-nomem`      | $3.294 (+495%) | $0.554 | $0.554 (+0%)  | $0.766 (+38%)  | $0.610 (+10%)  |
| `heavy`           | $2.158 (+89%)  | $1.144 | $1.717 (+50%) | $1.717 (+50%)  | $1.717 (+50%)  |
| `heavy-nomem`     | $2.744 (+457%) | $0.493 | $0.493 (+0%)  | $1.657 (+236%) | $1.578 (+220%) |
| `edits`           | $3.294 (+495%) | $0.554 | $0.594 (+7%)  | $0.837 (+51%)  | $0.696 (+26%)  |
| `long-deep`       | $2.429 (+58%)  | $1.542 | $1.311 (-15%) | $1.311 (-15%)  | $1.311 (-15%)  |
| `long-nomem-deep` | $2.929 (+229%) | $0.890 | $0.890 (+0%)  | $0.840 (-6%)   | $0.743 (-16%)  |

English, OpenAI:

| Scenario          | off            | split  | snapshot      | every 10      | every 25      |
| ----------------- | -------------- | ------ | ------------- | ------------- | ------------- |
| `sessions`        | $1.091 (+28%)  | $0.849 | $0.850 (+0%)  | $0.850 (+0%)  | $0.850 (+0%)  |
| `long`            | $1.065 (+32%)  | $0.808 | $0.813 (+1%)  | $0.813 (+1%)  | $0.813 (+1%)  |
| `sessions-nomem`  | $1.502 (+114%) | $0.702 | $0.683 (-3%)  | $0.683 (-3%)  | $0.683 (-3%)  |
| `long-nomem`      | $1.450 (+145%) | $0.591 | $0.591 (+0%)  | $0.658 (+11%) | $0.610 (+3%)  |
| `heavy`           | $0.974 (+27%)  | $0.769 | $0.882 (+15%) | $0.882 (+15%) | $0.882 (+15%) |
| `heavy-nomem`     | $1.262 (+128%) | $0.553 | $0.553 (+0%)  | $0.922 (+67%) | $0.907 (+64%) |
| `edits`           | $1.450 (+145%) | $0.591 | $0.607 (+3%)  | $0.679 (+15%) | $0.639 (+8%)  |
| `long-deep`       | $1.096 (+7%)   | $1.021 | $0.875 (-14%) | $0.875 (-14%) | $0.875 (-14%) |
| `long-nomem-deep` | $1.347 (+67%)  | $0.804 | $0.804 (+0%)  | $0.728 (-9%)  | $0.724 (-10%) |

Korean, Anthropic:

| Scenario          | off            | split  | snapshot      | every 10       | every 25       |
| ----------------- | -------------- | ------ | ------------- | -------------- | -------------- |
| `sessions`        | $4.188 (+73%)  | $2.415 | $2.441 (+1%)  | $2.441 (+1%)   | $2.441 (+1%)   |
| `long`            | $4.209 (+83%)  | $2.294 | $2.336 (+2%)  | $2.336 (+2%)   | $2.336 (+2%)   |
| `sessions-nomem`  | $7.006 (+362%) | $1.517 | $1.449 (-4%)  | $1.449 (-4%)   | $1.449 (-4%)   |
| `long-nomem`      | $6.865 (+624%) | $0.948 | $0.948 (+0%)  | $1.449 (+53%)  | $1.089 (+15%)  |
| `heavy`           | $3.787 (+70%)  | $2.228 | $3.062 (+37%) | $3.062 (+37%)  | $3.062 (+37%)  |
| `heavy-nomem`     | $5.812 (+559%) | $0.882 | $0.882 (+0%)  | $3.434 (+289%) | $3.278 (+272%) |
| `edits`           | $6.865 (+624%) | $0.948 | $1.034 (+9%)  | $1.610 (+70%)  | $1.276 (+35%)  |
| `long-deep`       | $3.982 (+51%)  | $2.632 | $2.398 (-9%)  | $2.398 (-9%)   | $2.398 (-9%)   |
| `long-nomem-deep` | $5.769 (+348%) | $1.286 | $1.286 (+0%)  | $1.524 (+18%)  | $1.226 (-5%)   |

Korean, OpenAI:

| Scenario          | off            | split  | snapshot      | every 10      | every 25      |
| ----------------- | -------------- | ------ | ------------- | ------------- | ------------- |
| `sessions`        | $1.387 (+33%)  | $1.046 | $1.057 (+1%)  | $1.057 (+1%)  | $1.057 (+1%)  |
| `long`            | $1.375 (+36%)  | $1.008 | $1.026 (+2%)  | $1.026 (+2%)  | $1.026 (+2%)  |
| `sessions-nomem`  | $2.149 (+149%) | $0.864 | $0.846 (-2%)  | $0.846 (-2%)  | $0.846 (-2%)  |
| `long-nomem`      | $2.095 (+195%) | $0.710 | $0.710 (+0%)  | $0.828 (+17%) | $0.743 (+5%)  |
| `heavy`           | $1.285 (+31%)  | $0.983 | $1.151 (+17%) | $1.151 (+17%) | $1.151 (+17%) |
| `heavy-nomem`     | $1.845 (+169%) | $0.685 | $0.685 (+0%)  | $1.289 (+88%) | $1.259 (+84%) |
| `edits`           | $2.095 (+195%) | $0.710 | $0.733 (+3%)  | $0.866 (+22%) | $0.789 (+11%) |
| `long-deep`       | $1.337 (+18%)  | $1.135 | $1.060 (-7%)  | $1.060 (-7%)  | $1.060 (-7%)  |
| `long-nomem-deep` | $1.831 (+119%) | $0.837 | $0.837 (+0%)  | $0.870 (+4%)  | $0.812 (-3%)  |

Every seed puts the lanes in the same order, except two pairs on OpenAI in English that lie within 1% of each other
and change sides between seeds: `snapshot` against `split` in `sessions`, and the two forced lanes in
`long-nomem-deep`.

### Prefix reuse

English, seed 1: sends that read from the cache, of the warm ones, and the average tokens read per send.

| Scenario          | off: Anthropic | off: OpenAI  | split: Anthropic | split: OpenAI | snapshot: Anthropic | snapshot: OpenAI |
| ----------------- | -------------- | ------------ | ---------------- | ------------- | ------------------- | ---------------- |
| `sessions`        | 4/90, 178      | 90/90, 2,033 | 89/90, 3,840     | 90/90, 3,887  | 80/90, 4,223        | 90/90, 4,308     |
| `long`            | 5/99, 215      | 99/99, 2,094 | 98/99, 3,821     | 99/99, 3,890  | 87/99, 4,133        | 99/99, 4,253     |
| `long-nomem`      | 5/99, 404      | 99/99, 2,264 | 99/99, 8,532     | 99/99, 8,293  | 99/99, 8,532        | 99/99, 8,293     |
| `heavy`           | 22/99, 966     | 99/99, 2,479 | 98/99, 3,821     | 99/99, 3,890  | 55/99, 2,377        | 99/99, 3,221     |
| `long-deep`       | 25/99, 1,456   | 99/99, 3,351 | 98/99, 3,821     | 99/99, 3,890  | 86/99, 5,145        | 99/99, 5,243     |
| `long-nomem-deep` | 25/99, 2,743   | 99/99, 4,538 | 99/99, 8,532     | 99/99, 8,293  | 99/99, 8,532        | 99/99, 8,293     |

Assembly merges the system text in front of the history into one entry, so on Anthropic the card shares one block, and
one breakpoint at its end, with the main prompt and the description. With the setting off, any change in the card
loses that whole block and everything after it: 4% to 31% of the warm sends read anything (all seeds). OpenAI still reads the text in
front of the card (about 2,000 tokens) on every send.

## Findings

### Off against `split`

`split` costs less in every scenario. With Structured Memory on, off costs 51% to 105% more on Anthropic and 7% to 36%
more on OpenAI; without it, where the history is whole and grows by appending, off costs three to seven times as much
on Anthropic. With `split`, the first break of an ordinary send is in the raw history (the previous tail's place),
never in the static text, except once when the memory card first appears.

### `snapshot` against `split`

It depends on which kind of lore-heavy the chat is.

- **Many long-lived entries within the budget (`long-deep`): `snapshot` wins** by 9% to 15% on Anthropic and 7% to
  14% on OpenAI. Structured Memory's own prefix rebuilds (12 in 100 sends) move the entries that stayed in the tail into
  the cached card, and the tail falls from a median of 2,203 tokens to 500.
- **A full budget (`heavy`): `snapshot` loses** by 37% to 50% on Anthropic and 15% to 17% on OpenAI. `overBudget`
  applies on 38 to 46 of 99 sends and is the reported reason on 34 to 42 (an earlier reason wins the report on the
  others), so the card changes on 46 to 55 sends. The rebuilds feed each other: a rebuild for any reason but
  `entryChanged` alone takes the keyword entries the last send carried into the card; with a median run of 2 sends one
  of them is soon off, its slot is retained, and with the budget full that is over the budget again.
- **Without Structured Memory the full budget hides it only by chance.** `heavy-nomem`'s plain `snapshot` equals
  `split` because the first send has no keyword entry active, so `initial` takes only the always-active entries and
  nothing rebuilds the card afterwards. A single forced rebuild starts the same chain (`overBudget` on 28 to 41
  sends, +220% to +289% on Anthropic). A first send with keyword entries active, a pause longer than the lifetime or a
  server restart would start it too.
- **Short-lived entries (scan depth 5): about even.** With Structured Memory, `snapshot` costs 0% to 3% more: each of
  its memory rebuilds also rebuilds the card, which on Anthropic loses the whole leading block with the description,
  while its tail is only some 300 tokens shorter than `split`'s. Without Structured Memory, pauses give it free
  rebuilds and it saves 2% to 6%; in a long session it never rebuilds and equals `split`. An earlier run with an empty
  description had `snapshot` ahead in `long` ($1.160 against $1.222, English, Anthropic): at this depth the sign follows
  the size of the text in front of the card.

### Rebuilding for cost alone in a long session

- **With Structured Memory the question does not arise here.** Its prefix rebuilds come every eight sends or so and
  give the card a rebuild at the price of the text in front of the memory. The forced lanes never rebuilt on their own:
  the one send on which the 10-send lane asked was rebuilt for the memory anyway.
- **Without it, a periodic rebuild pays only when entries stay active long.** At scan depth 5 (entries live two sends)
  both forced lanes cost more than plain `snapshot`: +10% to +53% on Anthropic. At scan depth 20 (entries live about 15
  sends) every 25th send saves 16% in English and 5% in Korean on Anthropic, and 3% to 10% on OpenAI. Every 10th send
  saves 6% in English but costs 18% more in Korean on Anthropic: the Korean history is about twice the tokens (18,316
  read per send against 8,532), and a rebuild writes all of it again.
- So a cost rule would gain in a long session without Structured Memory and with long-lived entries, and lose
  elsewhere. It would have to weigh the history a rebuild writes again against the tail tokens that have stayed active,
  not count sends.

### An identity-only edit of an always-active entry

`edits` changes the comment of the "World" entry before sends 33 and 67, its text unchanged. `split` and off are not
affected. In `snapshot` the first edit is an `entryChanged` rebuild: send 33 cost $0.0268 on Anthropic against about
$0.0061 for the sends around it, since the history is written again. After `entryChanged` alone nothing joins the card,
so the edited entry, now with a new identity, stays in the tail at full price until a rebuild for another reason; the
second edit then changes nothing. Over the session that is $0.040 (7%) on Anthropic and $0.016 (3%) on OpenAI in
English, $0.086 (9%) and $0.023 (3%) in Korean. An `insertorder` edit also reorders the card for `split` and off. How
often users make such edits the replay cannot say.

## Limits

- The story's replies are short and a scene lasts a few turns, so at the default depth entries come and go on almost
  every send. Real chats vary; the depth-20 scenarios show the other end.
- Every scenario starts from an empty chat, and its first send has no keyword entry active.
- The assumed lifetime is right in every scenario. A wrong one (the cache warmer, a one-hour cache) is not measured.
- A pool entry is a whole request: reading any prefix of it keeps all of it alive, where a provider keeps each
  breakpoint's entry on its own. Output tokens, tools, the one-hour write price and OpenRouter are not modelled.
- 100 sends; without Structured Memory the history never reaches the context limit, so it is never trimmed.
