# CBS Template Language and Message Rendering

## Scope

The shared CBS evaluator serves the tab and server. The tab also renders message Markdown, HTML, styles, assets and
inlays. Display transforms run on the server's transform service, which the tab calls and whose results both sides
cache.

## Guides

| Task                                                                                                                                                                                | Guide                               |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| CBS functions, host evaluation and limits, variables and toggles, ChatML, editor support                                                                                            | [CBS runtime](runtime.md)           |
| Message Markdown, sanitizing, streaming, inlays and other assets, shared styles, partial edits and code highlighting                                                                | [Message rendering](display.md)     |
| Display scripts, the server transform service and its routes, read guards and cache keys, plugin continuations, failures and retries, settled refresh, tab and server result caches | [Display transforms](transforms.md) |

## Files

- `shared/cbs/` holds the evaluator, registry and host contract. The static author docs are in `src/etc/airisu.cbs` and
  the search-excluded `src/etc/docs/{cbs_docs,cbs_intro,docs_text}.cbs`.
- `src/ts/parser/parser.svelte.ts` hosts CBS in the tab and renders Markdown. `server/src/jobs/cbsHost.ts` supplies the
  server host. `src/ts/parser/transformClient.ts` calls `server/src/prompt/transform.ts` through
  `server/src/routes/transform.ts` for display scripts.

See [scripts and triggers](../scripts-triggers.md) for script execution,
[chat transcript](../chat-transcript.md#message-row) for row lifetimes, [translation](../translation.md) for bilingual
sentence grouping and translated HTML, and [chat toggles](../chat-metadata.md#chat-toggles) for saved values and
presets.
