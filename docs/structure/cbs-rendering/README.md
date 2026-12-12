# CBS Template Language and Message Rendering

## Scope

The tab and server share CBS evaluation. The tab renders messages and calls the server for display scripts. Both sides
cache transform results.

## Guides

| Task                                                                                              | Guide                               |
| ------------------------------------------------------------------------------------------------- | ----------------------------------- |
| CBS functions, hosts, limits, variables, toggles, ChatML and Playground docs                      | [CBS runtime](runtime.md)           |
| Row history, Markdown, sanitizing, streaming, assets, inlays, CSS, partial edits and highlighting | [Message rendering](display.md)     |
| Display scripts, routes, read guards, caches, plugin continuations, retries and settled refresh   | [Display transforms](transforms.md) |

## Files

- `shared/cbs/` holds the evaluator, registry and host contract. The
  [Playground reference](runtime.md#other-parsers-and-editors) uses the live registry. `src/etc/airisu.cbs` and the
  search-excluded `src/etc/docs/{cbs_docs,cbs_intro,docs_text}.cbs` are static files.
- In `src/ts/parser/parser.svelte.ts`, follow [`risuChatParser`](runtime.md#evaluation) for tab evaluation and
  [`ParseMarkdown`](display.md#display) for rendering. `server/src/jobs/cbsHost.ts` supplies the server host.
- `src/ts/parser/transformClient.ts` calls `server/src/prompt/transform.ts` through `server/src/routes/transform.ts` for
  [display scripts](transforms.md#display-transform).

See [scripts and triggers](../scripts-triggers.md) for script execution,
[chat transcript](../chat-transcript.md#message-row) for row lifetimes, [translation](../translation.md) for bilingual
sentence grouping and translated HTML, and [chat toggles](../chat-metadata.md#chat-toggles) for saved values and
presets.
