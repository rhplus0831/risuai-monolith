# CBS Runtime, Variables, and ChatML

## Scope

Owns the shared CBS evaluator, host integration, variables, ChatML, and the CBS editor and Playground docs.

## Files

### CBS runtime

- `shared/cbs/registry.ts`: the CBS function catalogue, re-exported by `src/ts/cbs.ts` (`registerCBS`,
  `defaultCBSRegisterArg`). A function's rule is the comment at its registration (`lorebook`, `prefillsupported`).
- `shared/cbs/types.ts`: the host boundary (`CBSRegisterArg`, `RegisterCallback`, `CbsDatabase`, `CbsConditions`,
  `matcherArg`).
- `shared/cbs/evaluator.ts`: the parse loop, block statements, and matcher (module header; `createCbsEvaluator`,
  `CbsHost`, `CbsParseArg` `callStack`, `risuEscape`/`risuUnescape`, `isCbsPlainText`).
- `plainMatchText` in `shared/cbs/comments.ts` skips complete comments for plain lore keys and memory page names. It
  balances nested `{{...}}` calls without evaluating them and keeps unfinished comments searchable.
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

- `src/ts/parser/chatML.ts`: the client ChatML splitter (`parseChatML`), used by `src/ts/process/memory/hypav3.ts`;
  prompt-card ChatML uses `server/src/prompt/triggers.ts` `parseChatML` from `server/src/prompt/assemble.ts`.
- `src/lib/Others/MonacoEditor.svelte` has no CBS language support.

## Flows

### Evaluation

- The tab's `CLIENT_CBS_LIMITS` and the server's `serverCbsLimits` share `DEFAULT_CBS_MAX_WORK`. The tab allows 2 s per
  top-level parse. Server defaults are 5 s per template and 60 s cumulative per send, command run or transform request.
  See `shared/cbs/limits.ts` for the cooperative checks.
- After the host's scope checks and the call depth check, `parseText` returns plain text (`isCbsPlainText`) unchanged.
  It charges work in batches up to each clock check, including when a nested parse shares the caller's budget.
- `risuChatParserForDisplay` localizes `CbsLimitError` for the row and its streaming copy,
  `src/lib/ChatScreens/BackgroundDom.svelte` and `src/lib/Others/PopupEditor.svelte`. The standalone server LLM
  request's `cbs` callback uses `risuChatParserScoped` and reports a parse failure through
  `src/ts/process/request/transport.ts` (`parseInLoadedChat`).
- A tab parse for a chat pinned to a [character version](../persistence.md#character-versions) sees that chat's owner
  under its snapshot's card: `withParseOwner` in `parser.svelte.ts` puts the effective view in the head's place in the
  database's `characters` for that parse, where shared `contextChar` finds the owner, as the server's job database has
  it. The parse tracks the pin and the snapshot's arrival.
- Other characters, and reads outside a parse, stay the stored records. `getChatVar`, `getChatVarOf` and
  `globalToggleDefinitions` take the character's defaults from the same card.
- A supplied `chara` provides card fields. Transcript readers use the database's context character and its chats.
- `matcherArg.chatID` is the row's offset in the held message array. `chatindex`, `lastmessageid`, `pick` and `rollp`
  use `absoluteChatIndex` and `totalMessages`. The tab reads missing coordinates once on demand (`withChatCoordinates`
  in `parser.svelte.ts`), including across recursive calls. The server host reads its complete chat.

## State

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
- CBS has no group branch. The evaluator ignores a group `chara`, and the character-field functions read only a
  `type: "character"` record (`fieldCharacter` in `shared/cbs/registry.ts`), so an archived group's chat that a direct
  API call names ([server limitations](../server-generation.md#limitations)) gets empty fields. See
  [Archived groups](../characters-modules.md#archived-groups) for the tab boundary.
- `src/lib/Playground/PlaygroundDocs.svelte` uses `registerCBS` for live function descriptions.

## Invariants

- Mutating functions must respect `rmVar` and `runVar`. For example, `setvar` clears the call under `rmVar`, writes only
  with `runVar`, and otherwise leaves the call literal.
- Keep aliases and name normalization compatible. Shared cards use historical spellings.
- `arrayassert` and `objectassert` charge new array slots before a write can grow an array, including by setting
  `length`. `element` walks the JSON value's own keys and indices. It returns strings unchanged, other values as JSON
  text and `"null"` for a missing path. It also follows nested strings containing JSON.
- If the host can parse a nested `#each` item but runs out of stack serializing it, `eachSlotText` uses `"undefined"`
  for that slot. The loop still charges the replacement and continues with the next item.
- CBS dates use the evaluating host's time zone. `dateTimeFormat` formats month and weekday names in English.
  `metadata::browserlang` and its aliases read the tab language separately.

## Recipes

### Add a CBS function

1. Add an entry in `shared/cbs/registry.ts:registerCBS`: name, callback, aliases, precise `description`. Use only
   injected helpers (a new host read is a new `CBSRegisterArg` field in `shared/cbs/types.ts`, wired in
   `parser.svelte.ts` and `server/src/jobs/cbsHost.ts`). The file is strict-checked by the server `tsc`.
2. Read explicit coordinates and the lazy `getChatCoordinates` fallback as `chatindex` and `lastmessageid` do. Add a
   function to `safeNames` in `shared/cbs/historyProof.ts` only if it reads just its arguments and its own row. Other
   functions cause a windowed chat to load its history before evaluation.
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
- Host parity: `server/src/tests/fixtures/cbs-parity.json` holds hand-derived cases pinning the legacy quirks, run
  through the client host (`src/ts/parser/tests/cbs/hostParity.test.ts`) and a Node host
  (`server/src/tests/cbs.test.ts`). `hostParity.test.ts` also checks the window coordinates and `isCbsHistoryFree`.
- `server/src/tests/cbsLimitsJobs.test.ts` drives the job channel against a fake provider to check that a CBS budget
  error stops the job at the failing stage.
- `slow`: the fresh-process cases of `server/src/tests/cbsLimits.test.ts`.
- `src/ts/parser/tests/chatML.test.ts` has skipped and FIXME cases.

See [message rendering](display.md#tests) for the parser suite and editor tests. Many registry functions have no direct
tests.

## Known Hazards

### Limitations

- `{{// ...}}` stays literal everywhere in rendered and prompt text: `shared/cbs/registry.ts` registers it `doc_only`,
  so the evaluator leaves it. Only name matching strips it and `{{comment:...}}`, multiline and empty bodies included:
  lore keys (`searchMatch` in `shared/lore/activation.ts`) and Structured Memory page names
  ([`pageNamedInTexts`](../structured-memory/read.md#gotchas)). Decision: client/server and upstream parity
  (`server/src/tests/fixtures/cbs-parity.json`).
- The evaluator has quadratic paths in nesting, `#each` and `filter`. The cooperative budget bounds total work across
  branches of a `call::` fan-out, while the call stack limit bounds nesting. A budget error terminates server jobs that
  hit it. Decision: the limits are policy (`server/src/jobs/cbsHost.ts`); the `call::` trade-off is pinned in
  `server/src/tests/cbsCallDepth.test.ts`.

### Gotchas

- `{{time}}` and `{{date}}` print unpadded fields. Use `{{time::HH:mm:ss}}` and `{{date::YYYY-MM-DD}}` for leading
  zeros. Both functions divide an explicit timestamp by 1,000 before reading it as milliseconds.
- `{{lastmessage}}` returns the stored text without parsing it. `server/src/tests/fixtures/cbs-parity.json` pins these
  quirks.
