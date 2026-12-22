# Dynamic section over a role-play session (2026-12-23)

Where the default [compaction policy](../../../structure/structured-memory/read.md#dynamic-section-compaction) falls
for a chat whose template puts the `dynamic` card in front of the history, at the size of a long role-play. Read from
`server/src/tests/assemble.dynamicSectionScenario.test.ts` over `server/src/tests/dynamicSectionScenario.ts`, through
assembly with a counter of one token a character and three a message. The sizes are an example of that shape, not a
setting: nothing in the product depends on them.

**No figure here is a provider's cache read or bill.** The cache reads are estimates from the request bodies alone
(`createPromptCachePool` in `server/src/tests/fixtures/memory/structured/cacheDiagnostics.ts`, Anthropic rules with the
20-block lookback). The tokens are the fake counter's; a real tokenizer gives other counts for the same texts.

## Conditions

- Template: rules, `memory`, `lorebook`, `dynamic`, then the whole chat. `loreCacheMode: "split"`, automatic cache
  points on, maximum context 100,000 (memory maximum 40,000), lorebook budget 20,000, assumed cache lifetime 5 minutes.
- Long-term memory: one `always` page. Ongoing details: Ada (`auto`, on stage) with 40 relationships of about 500
  tokens each. Keyword lore: ten entries of about 1,100 tokens. The section's first base is 36,144 tokens: 24,776 of
  ongoing details and 11,368 of lore.

## The session

| Send                         | Action  | Updates | Update tokens | Stale tokens | Marks      |
| ---------------------------- | ------- | ------: | ------------: | -----------: | ---------- |
| First                        | compose |       0 |             0 |            0 | 0, 1, 2, 4 |
| One relationship changed     | append  |       1 |           338 |          509 | 0, 1, 2, 5 |
| New keyword entry            | append  |       2 |         1,221 |          509 | 0, 1, 2, 6 |
| Keyword gone, event recorded | append  |       3 |         1,317 |          509 | 0, 1, 2, 7 |
| Entry back                   | reuse   |       3 |         1,317 |          509 | 0, 1, 2, 7 |
| Quiet turn                   | reuse   |       3 |         1,317 |          509 | 0, 1, 2, 7 |
| History trimmed (23 of 76)   | reuse   |       3 |         1,317 |          509 | 0, 1, 2, 7 |

No limit is reached: 3 updates of 20, one item changed once of 5, 1.4% stale of 20%, 1,317 update tokens of 10,000.
Each send repeats the last one's prompt up to that send's section end, byte for byte, and the estimated read of every
send after the first covers at least those tokens.

## Where each default is reached

Each row starts again from the first send.

| Change per send                   | Reached at            | Before the rebuild                       |
| --------------------------------- | --------------------- | ---------------------------------------- |
| One relationship changed again    | 5th (`itemChanges`)   | 4 updates, item changed 4 times          |
| Four relationships replaced       | 4th (`stalePercent`)  | 12 replaced, 6,308 stale of 37,184 (17%) |
| One new 1,100-token keyword entry | 8th (`patchTokens`)   | 7 updates, 9,354 update tokens           |
| Past the assumed lifetime         | that send (`expired`) | any                                      |

A send is judged with its own patch, so the update that would reach a limit is folded into the new base instead of
being sent. After any rebuild the base holds each item once at its latest text, the next change is `<Update 1>`, and
the rebuilt request repeats only the front (rules, long-term memory, the lorebook card).

## Run it again

```bash
pnpm --silent test:agent server/src/tests/assemble.dynamicSectionScenario.test.ts
```
