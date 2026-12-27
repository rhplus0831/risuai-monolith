# CBS Runtime, Variables, and ChatML

## Scope

Owns the shared CBS evaluator, host integration, variables, ChatML and Playground reference. See
[message rendering](display.md#display) for windowed rows and style evaluation.

## Files

### CBS runtime

- `shared/cbs/registry.ts`: the CBS function catalogue, re-exported by `src/ts/cbs.ts` (`registerCBS`,
  `defaultCBSRegisterArg`). A function's rule is the comment at its registration (`lorebook`, `prefillsupported`).
- `shared/cbs/types.ts`: the host boundary (`CBSRegisterArg`, `RegisterCallback`, `CbsDatabase`, `CbsConditions`,
  `matcherArg`).
- `shared/cbs/evaluator.ts`: the parse loop, block statements, and matcher (module header; `createCbsEvaluator`,
  `CbsHost`, `CbsParseArg` `callStack`, `risuEscape`/`risuUnescape`, `isCbsPlainText`).
- `plainMatchText` in `shared/cbs/comments.ts` skips complete comments for plain lore keys and memory page names. It
  balances nested `{{...}}` calls without evaluating them and keeps unfinished comments searchable. `withoutHiddenCalls`
  drops complete comments and hidden keys the same way, for code that sends, speaks or hashes a stored message without
  evaluating it.
- `shared/cbs/historyProof.ts`: `isCbsHistoryFree`, which proves that text reads no transcript row beyond its own, so a
  windowed chat can evaluate it without loading its history (module header; `safeNames`).
- `shared/cbs/limits.ts`: cooperative evaluation limits (module header; `CbsLimits`, `CbsLimitError`, `CbsLimitReason`,
  `DEFAULT_CBS_MAX_WORK`, `enterCbsParse`/`leaveCbsParse`, `spendCbsWork`, `replaceAllBound`).
- `shared/cbs/calc.ts`: the `{{? ...}}` and trigger calculator (`calcString`, `CalcVariables`);
  `src/ts/process/infunctions.ts` adapts it to the tab, and `server/src/jobs/cbsHost.ts` to the server.

### Variables

- `src/ts/parser/chatVar.svelte.ts`: the variable accessors (`getChatVar`/`setChatVar`, `getChatVarOf`/`setChatVarOf`,
  `getGlobalChatVar`/`getGlobalChatVarOf`, `globalToggleDefinitions`).
- `shared/prompt/toggles.ts`: toggle definitions and the global-value resolution (`parseToggleSyntax`, `valueToggles`,
  `toggleDefault`, `resolveGlobalChatVar`).

### Other parsers and editors

- `src/ts/parser/chatML.ts` supplies `parseChatML` to `src/ts/process/memory/hypav3.ts`. Keep it aligned with
  `server/src/prompt/triggers.ts`. Both take reasoning out with `stripThoughtsBlock` (`shared/llm/responseChecks.ts`).
  The server splitter takes a CBS callback from callers including `server/src/prompt/assemble.ts` for prompt cards and
  `server/src/prompt/memory/memoryTaskHost.ts` for memory tasks.
- `src/lib/Playground/PlaygroundDocs.svelte` uses `registerCBS` for live descriptions, including `doc_only` entries.
  Search matches names and aliases.
- The popup's CBS preview displays parsed text in a `pre`. For `src/lib/Others/MonacoEditor.svelte`, see
  [editor controls](../ui-theming.md#dialogs-popovers-and-portals).

## Flows

### Evaluation

- The tab's `CLIENT_CBS_LIMITS` and the server's `serverCbsLimits` share `DEFAULT_CBS_MAX_WORK`. The tab allows 2 s per
  top-level parse. Server defaults are 5 s per template and 60 s cumulative per send, command run or transform request.
  See `shared/cbs/limits.ts` for the cooperative checks.
- After the host's scope checks and the call depth check, `parseText` returns plain text (`isCbsPlainText`) unchanged.
  It charges work in batches up to each clock check, including when a nested parse shares the caller's budget. Frames
  nested in one text have no depth limit of their own: `setStackType` grows the stack, and only the work and time limits
  stop deep text.
- `risuChatParserForDisplay` localizes only `CbsLimitError` for the row, streaming copy,
  `src/lib/ChatScreens/BackgroundDom.svelte` and `src/lib/Others/PopupEditor.svelte`.
- `risuChatParser` with a `chatRef` resolves [display IDs](../chat-metadata.md#chat-binding) via `chatDisplayIds`. With
  all three IDs it uses `risuChatParserScoped`, otherwise it uses the tab's settings views. Plugin hooks and the
  standalone LLM `cbs` callback (`parseInLoadedChat` in `src/ts/process/request/transport.ts`) pass their captured scope
  directly. Missing targets fail the scoped parse even for plain text.
- For a [version pin](../persistence.md#character-versions), `withParseOwner` in `parser.svelte.ts` tracks the pin and
  snapshot arrival. It substitutes the effective card only for the owner in `characters` during evaluation, matching the
  server job's view. `getChatVar`, `getChatVarOf` and `globalToggleDefinitions` read defaults from that card.
- A supplied `chara` provides card fields. Transcript readers use `contextChar` and its chats. The server's
  `createJobCbsHost` hides the [reroll carrier](../server-generation.md#reroll-in-place) while requested and strips
  candidate and checkpoint fields from the visible rows. Only the job's own chat accepts variable writes.
- `matcherArg.chatID` indexes the held array. `chatindex` uses `absoluteChatIndex`, while `lastmessageid`, `pick` and
  `rollp` use `totalMessages`. The tab reads missing coordinates once on demand (`withChatCoordinates` in
  `parser.svelte.ts`), including across recursive calls. The server uses its visible chat.

## State

`scopedEvaluators` in `parser.svelte.ts` caches up to 16 evaluators by prompt preset, model preset and persona IDs. The
IDs stay fixed while the parser reads the current records on each call.

### Variable storage

- Chat variables live in `Chat.scriptstate`; `setChatVarOf` and `setChatVar` use `mergeChatMeta` for
  [single-entry writes](../chat-store.md#map-merges). The accessors use the supplied `chatRef` through the host, or the
  selected chat without one. See `shared/cbs/evaluator.ts` for temporary variables and `#func` scope.
- `GLGlobalVariables` holds per-chat overrides. `globalToggleDefinitions` supplies `chatToggleDefinitions` for the
  sidebar and preset operations. Those callers and CBS use `resolveGlobalChatVar` for defaults and lookup order. See
  [Chat toggles](../chat-metadata.md#chat-toggles) for stored values and preset writes.

## Coupling

- The [tab renderer](display.md#client-host-and-renderer) hosts CBS for Markdown and GUI templates.
- The tab calculator uses the selected chat's variables even with a supplied `chatRef`. `risuChatParserScoped` keeps
  that selection and uses the scope's preset defaults. The server calculator reads the job's chat.
- The evaluator ignores a group `chara`. With an [archived group](../characters-modules.md#archived-groups) as the
  [server context](../server-generation.md#limitations), `fieldCharacter` in `shared/cbs/registry.ts` supplies no card
  fields. `{{char}}` can still return a supplied name or the group's name.

## Invariants

- Mutating functions must respect `rmVar` and `runVar`. For example, `setvar` clears the call under `rmVar`, writes only
  with `runVar`, and otherwise leaves the call literal.
- Keep aliases and name normalization compatible. Shared cards use historical spellings.
- `arrayassert` and `objectassert` charge new array slots before a write can grow an array, including by setting
  `length`. `element` walks the JSON value's own keys and indices. It returns strings unchanged, other values as JSON
  text and `"null"` for a missing path. It also follows nested strings containing JSON.
- If the host can parse a nested `#each` item but runs out of stack serializing it, `eachSlotText` uses `"undefined"`
  for that slot. The loop still charges the replacement and continues with the next item.
- Evaluated text can be read again as a part of the source, as in RisuAI: CBS in an entry of `#each` or an argument of
  `call::` runs, `$&` and the like in it are patterns of `replaceAll`, and an `{{:else}}` or a line break in any value
  counts in a `#when` written in one line. Shared cards can rely on it. `plainValues` turns it off, and only Chat HTML
  passes it, because the owner's tags stand in that text. The result then has other signs for the braces of a value
  until `showCbs`, so a tag in it is one that CBS has left as text. `loop.test.ts` holds both ways.
- CBS dates use the evaluating host's time zone. `dateTimeFormat` formats month and weekday names in English.
  `metadata::browserlang` and its aliases read the tab language separately.

## Recipes

### Add a CBS function

1. Add an entry in `shared/cbs/registry.ts:registerCBS`: name, callback, aliases, precise `description`. Use only
   injected helpers (a new host read is a new `CBSRegisterArg` field in `shared/cbs/types.ts`, wired in
   `parser.svelte.ts` and `server/src/jobs/cbsHost.ts`). The file is strict-checked by the server `tsc`.
2. Read explicit coordinates and the lazy `getChatCoordinates` fallback as `chatindex` and `lastmessageid` do. Add a
   function to `safeNames` in `shared/cbs/historyProof.ts` only if it reads just its arguments and its own row. Other
   functions make a [windowed row](display.md#windowed-and-streaming-rows) request history before evaluation.
3. Add a test under `src/ts/parser/tests/cbs/` using the `cbs` helper from `lib.ts`.
4. Confirm it appears in Playground → CBS docs.

### Change variable semantics

`chatVar.svelte.ts` plus the `getvar`/`setvar`/`tempvar`/`getglobalvar` callbacks.

## Tests

Runner, slow-test, and timing rules belong to [test-harness](../test-harness.md).

- Server host and limits: `pnpm --silent test:agent server/src/tests/cbs*.test.ts`.
- Shared toggles: `pnpm --silent test:agent shared/prompt/toggles.test.ts`.
- `src/ts/parser/tests/cbs/lib.ts`: the `cbs` helper writes a `{{op::args}}` string; `holdMockedChats` installs fixture
  characters and chats the way boot does.
- `server/src/tests/fixtures/cbs-parity.json` pins legacy quirks across `src/ts/parser/tests/cbs/hostParity.test.ts` and
  `server/src/tests/cbs.test.ts`. The first checks window coordinates and `isCbsHistoryFree` through
  `isDisplayCbsHistoryFree`. The second uses the fixture database and empty module lists in
  `server/src/tests/cbsHost.ts`.
- `src/ts/parser/tests/scopedParser.test.ts` covers captured IDs, live edits, missing targets and display fallback.
- `server/src/tests/cbsLimitsJobs.test.ts` drives the job channel against a fake provider to check that a CBS budget
  error stops the job at the failing stage.
- `slow`: the fresh-process cases of `server/src/tests/cbsLimits.test.ts`.
- `src/ts/parser/tests/chatML.test.ts` checks role separators even when messages omit `<|im_end|>`. A final bare
  `assistant` stays user content.
- Compare that suite with `server/src/tests/thoughts.test.ts` for `<Thoughts>` extraction. Within each part, both
  splitters pair the tags as the renderer does, but put a provider's block together again when its reasoning names a
  tag. They take one capture per block. The text between two blocks, a tag without a partner and an empty block stay in
  the content.

See [message rendering](display.md#tests) for the parser suite and editor tests. Many registry functions have no direct
tests.

## Known Hazards

### Limitations

- The evaluator leaves `{{// ...}}` literal (`doc_only`) and still runs calls inside it. `{{comment:...}}` emits a
  comment only when displaying. `plainMatchText` strips both forms, including multiline and empty bodies, for plain lore
  keys (`searchMatch` in `shared/lore/activation.ts`) and Structured Memory page names
  ([`pageNamedInTexts`](../structured-memory/read.md#gotchas)). Decision: client/server and upstream parity
  (`server/src/tests/fixtures/cbs-parity.json`).
- A pass whose result is stored as the message (`forStorage`: `editinput`, `editoutput` and the CBS pass over the chat)
  keeps `{{comment:...}}` and `{{hidden_key:...}}` in it, except inside another call's arguments. The display shows the
  comment and the lore scan reads the key. Upstream deletes both when it sends.
- Nesting (`push`/`pop`), `#each` tail queuing (rejoining delimiter boundaries) and `filter` deduplication (`Map`) no
  longer run quadratic array shifts, prefix copies or `indexOf` scans. The budget still keeps the original depth,
  spliced-length and `filter` lookup charges so runaway inputs and `call::` fan-outs still hit `maxWork`, while the call
  stack limits nesting. A budget error terminates server jobs that hit it. Decision: the limits are policy
  (`server/src/jobs/cbsHost.ts`); `call::` is pinned in `server/src/tests/cbsCallDepth.test.ts`.

### Gotchas

- `{{time}}` and `{{date}}` print unpadded fields. Use `{{time::HH:mm:ss}}` and `{{date::YYYY-MM-DD}}` for leading
  zeros. Both take Unix microseconds and divide by 1,000 before reading milliseconds. Zero uses the current clock.
- `{{lastmessage}}` returns the stored text without parsing it, less its comments and hidden keys.
  `server/src/tests/fixtures/cbs-parity.json` pins these quirks.
