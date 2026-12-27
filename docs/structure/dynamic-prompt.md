# Dynamic prompt sections and lore caching

## Scope

Use this guide for the prompt template's `dynamic` card, lore cache placement, patch reuse, compaction and provider
cache markers. A section may contain lore, Structured Memory or both. Follow
[lore activation](chat-pipeline.md#lore-matching) and [memory selection](structured-memory/read.md#the-read-path) for
what qualifies, and [chat screen](chat-screen.md#dynamic-section-compaction) for manual compaction.

## Files

- `shared/prompt.ts` defines template eligibility, slot insertion and preferences. `src/ts/process/dynamicSlotGuard.ts`
  checks the bound preset in the tab. `server/src/prompt/assemble.ts` checks the effective template, places the section
  and verifies the final prompt.
- `server/src/prompt/lorePlacement.ts` splits lore and owns the snapshot store (`createLoreSnapshotStore`).
  `server/src/prompt/loreDynamicItems.ts` builds updates for moved entries.
  `server/src/prompt/memory/structured/dynamicItems.ts` supplies
  [memory updates](structured-memory/read.md#dynamic-section-items).
- `server/src/prompt/dynamicPlacement.ts` combines the updates and attributes tokens.
  `server/src/prompt/dynamicSection.ts` owns the base, patches and in-process store (`createDynamicSectionStore`).
  `server/src/prompt/runner.ts` leases and commits it.
- `shared/dynamicCompaction.ts` resolves settings and thresholds (`resolveDynamicCompactionPolicy`,
  `reachedDynamicLimits`). `server/src/routes/dynamicSection.ts` checks manual requests against the store and source
  revisions from `server/src/prompt/dynamicSources.ts`.

## Flows

### Template checks

1. With Structured Memory enabled or `promptSettings.loreCacheMode` configured, `checkDynamicSlotPreference` compares
   the preset's slot with `db.preferDynamicSlot` (default true). `promptSettings.ignoreDynamicSlotPreference` opts out.
   Utility bots using their own template bypass the check.
2. `DefaultChatScreen.svelte` calls `refuseDynamicSlotMismatch` before writing. After the dialog the tab rechecks the
   binding and mismatch before inserting a slot or opting out. Unresolved pins defer to the server.
   `checkServerDynamicSlotMismatch` can stop `assemblePrompt` with `dynamicSlotPreferenceMismatch`.
3. The first `dynamic` card in the active preset takes the section and current point. If a section cannot fit, the card
   takes `midTerm`, the lore tail and volatile memory in that order. Without a slot, Structured Memory sends one tier,
   with no pinned prefix or `rawBuffer`. Lore caching is off.

### Lore placement

`loreCachePlacement` checks `loreCacheApplies` separately from the slot preference. The preset's own template must have
exactly one `lorebook` before both the first `chat` and first `dynamic` cards. Both must exist and any manual `cache`
card disqualifies the template.

- `splitLore` keeps user and assistant entries and constant, cacheable system entries on the card. Other card-bound
  system entries move to one volatile `<Active Lorebook Entries>` tail. Both count toward `lorebook` before history
  trimming.
- `snapshot` reuses the last successful card (`composeLoreSnapshot`). Slots are keyed by an activation-field hash.
  Inactive slots are rendered again and new entries go to the tail. `loreSnapshotReasons` checks `initial`, `expired`,
  `entryChanged` and `overBudget`. `prefixChanged` hashes the trimmed, merge-aware prefix without memory tags.
- `planLoreDynamicUpdate` keys moved entries by list and unique id, falling back to stored fields. An inactive entry can
  stay as sent. Mark non-`cacheable` or edited inactive entries removed. Each version still transmitted, including
  superseded and removed text, counts once against the lore budget.
- Rebuild if placement stops applying, an entry moves elsewhere, or an entry or its sources can no longer be sent. Check
  `@@inject_lore`, `{{position::}}` and `{{lorebook}}` dependencies even for old versions. A new base includes only
  currently active lore.

### Dynamic section placement

Each `planDynamicPlacement` pass starts from the same committed section. `planDynamicSection` composes a fresh base when
the section is absent (`initial`) or fails verification (`unreproducible`). Otherwise it compares current lore and
memory with the last sent versions. It reuses the section or appends one numbered patch unless a rebuild takes
precedence.

- A changed prefix (`DynamicSection.front`) triggers `prefixChanged` if the section has patches or a fresh base would
  differ. Check the assembled and sent prefixes after hooks and final trimming. Growing history before the card changes
  the prefix every turn. Trimming behind it leaves the prefix intact.
- Trim history first. If the prompt with tools still exceeds context, compact the section (`context`), then fall back to
  individual parts. This can happen before hooks and again in place after hooks if they left the section intact.
- `findDynamicEntries` checks that every entry survived in order. On a successful non-preview, non-OOC reply, the runner
  (`replyCommits`) commits the intact section or discards the old one if the final prompt no longer matches the plan. A
  failed or aborted request does neither. Reuse also refreshes `committedAt` to the last reply request's start.

### Dynamic section compaction

`planDynamicSection` measures the section including this send's patch in main-model tokens (`measureDynamicSection`).
Reached limits rebuild the base from current items without calling a model or editing source records. Numeric limits
apply to sections with patches. Expiry requires a positive lifetime and either patches or a change to the base.

| Setting         | Threshold                                                                          | Default |
| --------------- | ---------------------------------------------------------------------------------- | ------: |
| `patchCount`    | Patches after the base                                                             |      20 |
| `itemChanges`   | Most replacements, removals or returns of any one item                             |       5 |
| `stalePercent`  | Percent of tokens replaced or removed, each sent version counted once              |      20 |
| `patchTokens`   | Tokens across all patches                                                          |  10,000 |
| `onCacheExpiry` | [Assumed cache lifetime](llm-requests.md#provider-caching-and-tool-replay) elapsed |      on |

`chatDynamicCompactionPolicy` in `shared/chatMemory.ts` starts from the active Structured Memory preset's
`structured.dynamicCompaction`, otherwise the defaults, including for lore alone. `mainDynamicCompactionPolicy` in
`server/src/llm/request.ts` overlays the main connection's `dynamicCompaction` each send. The defaults are starting
points. See the [session measurement](../reports/measurements/server/dynamic-section-session-2026-12-23.md).

### Cache markers

With `db.automaticCachePoint` and no template `cache` card, assembly selects at most four `cachePoint` entries after the
final recheck. Provider adapters decide how to transmit them.

1. Prefer the last nonblank leading static entry, the leading Structured Memory `longTerm` prefix and the static entry
   following that prefix (`lorebook`).
2. Mark the section's last entry unless an open-ended `chat` range precedes the card. Fill remaining slots with up to
   three nonblank history entries before the card. Skip other memory entries, shared objects and subsequent history.

- An appended patch moves the end marker forward by one entry, preserving the earlier prefix. The table covers a section
  before chat history.

  | Route                                                 | Section entries                                | Marker                                            |
  | ----------------------------------------------------- | ---------------------------------------------- | ------------------------------------------------- |
  | Claude Messages: Anthropic, Bedrock, NanoGPT Messages | one `system` block each                        | `cache_control` on that block (20-block lookback) |
  | OpenRouter Chat                                       | one `system` message each, a one-block array   | `cache_control` on that block                     |
  | OpenAI GPT-5.6 Chat, Responses (non-OpenRouter)       | one `system`/`developer` entry each            | `prompt_cache_breakpoint: { mode: "explicit" }`   |
  | Other OpenAI-compatible Chat, Responses               | one `system` message each                      | none sent                                         |
  | Gemini                                                | joined by blank lines into `systemInstruction` | none sent                                         |

- Non-OpenRouter GPT-5.6 Chat and Responses requests also default `prompt_cache_key` from `chatRef.chatId` (capped at 64
  chars) when at least one explicit breakpoint is present and `additionalParams` does not supply `prompt_cache_key`.
  OpenRouter GPT-5.6 keeps `cache_control` only, and `useInstructPrompt` (no `body.messages` array) emits neither.

- With the section's end marked, assembly sets two hints that no provider request or plugin provider prompt carries.
  `cacheBlock` on the section's entries keeps an OpenRouter message a block array once its marker moved on. Other
  unmarked messages stay strings.
- `cacheYield` names the markers `limitCacheControls` drops first, last one first (`yieldingCacheControl`): history in
  front of the card, then the leading static text where a `longTerm` or `lorebook` marker covers it. So beside a
  request-wide `cache_control` or a tool continuation, the `longTerm`, `lorebook` and section markers stay.
- Behind the first chat message, a Claude request sends a section entry as a `user` text block of its own, and Gemini
  joins it to the user turn in front by a line break. No provider's cache read is measured in the tests: they check the
  request bodies.

## State

- `DynamicSection` retains rendered text, unlike lore snapshots and memory placement metadata. Restart, epoch change or
  chat invalidation requires a fresh section. Manual preview and confirmation use `loreSourcesFingerprint` and
  `chatSourcesFingerprint` to detect source changes.
- `ContextReport.dynamicSection` records action, reason, counts and the prior section (`before`). See
  [memory accounting](structured-memory/read.md#state) for `memory.dynamic` and
  [the context meter](chat-screen.md#dynamic-section-compaction) for the controls.

## Coupling

- Follow [provider caching](llm-requests.md#provider-caching-and-tool-replay) for the request-wide marker limit, tool
  continuations and `assumedCacheTtlMs`.
- Check [prompt settings](settings-i18n.md#pages) when changing insertion or policy overrides and
  [generation](server-generation.md#prompt-job-execution) when changing commit timing.

## Invariants

- Preserve absent overrides (inherit), `null` numeric limits (disabled) and the boolean expiry switch. Neither settings
  layer enters the memory task fingerprint. `DynamicRequiredRebuild` reasons (`revoked`, `promoted`, `budget`) override
  the policy. A removal patch alone would still send the old text.
- System entries never merge across a `dynamic` card, even an empty one. Implicit `longTerm` goes before the card. A
  character `depth_prompt` counts without dynamic text.
- On models that merge system messages, Structured Memory counts merged entries within the snapshot card and counts the
  tail separately, both at initial selection and after a lore rebuild. The context report keeps raw card and tail
  counts. History trimming uses any decrease in the snapshot budget. The final recheck enforces post-merge growth.
- Coordination uses actual order: pre-history cards before `lorebook`/`memory` format ahead of selection so a real
  prefix change reclaims retained lore and `longTerm` space before budget rejection. When `lorebook` precedes
  `longTerm`, `loreCardHash` or an intervening change before an explicit pre-history `memory` card coalesces valid
  pending items without resetting `lorebook`. When `longTerm` precedes `lorebook`, only a sent prefix change or expiry
  rebuilds `lorebook`. Late lore shrinkage uses `retrim`. The final recheck enforces post-merge growth.

## Recipes

- For a misplaced entry, check template eligibility, then trace the owner's moved items or
  [memory tags](structured-memory/read.md#dynamic-section-items) through placement, final trimming and the provider
  body.
- For repeated rebuilds, compare the report reason with the prefix, retained versions, budgets and expiry. Reproduce on
  consecutive sends. Preview never advances the store.

## Tests

- `pnpm --silent test:agent dynamicSlot dynamicCompaction dynamicSection dynamicItems loreDynamicItems lorePlacement jobRequestModelPreflight`
  covers slot guards, limits, inheritance, store behavior, placement and routes.
- `server/src/tests/dynamicSectionCacheSends.ts` sends five requests as a section is composed, updated twice, resent,
  then compacted. `assemble.dynamicSectionCache.test.ts` checks markers. `llmDynamicSectionCache.test.ts` checks route
  bodies and warmer.
- `promptRunner.dynamicSectionScenario.test.ts` sends a Structured Memory chat with lore through jobs, changing records
  between sends, and compacts its [dynamic section](chat-screen.md#dynamic-section-compaction) through the routes. Its
  preset records only on request, so no writer run moves the memory revision between a preview and its confirmation.
- `server/src/tests/dynamicDevice/` is a seeded test harness for the dynamic section. `generator.ts` draws user actions
  from a seed, `driver.ts` runs them through jobs with `promptRunnerHarness.ts`, and `judge.ts` checks every recorded
  request against `rules.ts` without calling the product's selection code. `dynamicDevice*.test.ts` test the judge,
  generator and shrinker without a server. `promptRunner.dynamic{Cases,Controls*,Driver,Shipped}.test.ts` hold fixed
  sequences.
- `promptRunner.dynamicSweep.test.ts` runs `PINNED_SEEDS` in the gate. Its header lists the `DYNAMIC_*` variables for
  seed ranges, the second action tier, the card before the last message, and message edits. `KNOWN_DEFECTS` in
  `shrink.ts` names product defects that a run counts without failing. Remove an entry and its `DYNAMIC_ACCEPTANCE=1`
  case in `promptRunner.dynamicCases.test.ts` with the fix.
- `pnpm --silent test:agent server/src/tests/dynamicDevice server/src/tests/promptRunner.dynamic` exercises the seeded
  cases. See [manual compaction tests](chat-screen.md#tests) for the browser flow.

## Known Hazards

### Limitations

- With `loreCacheMode` set, moved entries read as more recent at the template's `dynamic` card, and any history placed
  after that card is not marked by `automaticCachePoint`. Decision: Lorebook Prompt Cache D2 and D4
  ([archive](../archived-plan/README.md)).
- A `dynamic` card is obeyed wherever the template has it. `dynamicSlotBeforeMemory` and `templateCheck` warn when it
  precedes an explicit `memory` card. Before all `chat` cards, `dynamicSlotBeforeChat` explains why post-dynamic chat
  messages do not reuse cache on dynamic changes. A manual `cache` card that marks an entry behind it covers changing
  text. Behind an assistant prefill, it ends the prefill on sends with dynamic text. Decision: the block marks the place
  (owner, 2026-12-16).
- `snapshot` keeps an entry after its keyword is gone until a rebuild. A late rebuild can add tokens after the trim.
  Changing a kept entry's key, comment or order rebuilds the card. A `presetChain` switch that changes the prompt before
  the card rebuilds it. Decision: Lorebook Prompt Cache D5 and D7 ([archive](../archived-plan/README.md)).
