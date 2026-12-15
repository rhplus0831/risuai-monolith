# Lorebook Prompt Cache Plan

Status: drafted and audited 2026-12-16 at `04a241abd`. Landed: 1 (`f84070790`), 2 (`48e9d6a9a`), 3 (`5a8dcbb2b`), 4 (`369ad37ea`). The
[audit](../reports/audits/plan-runner/lorebook-prompt-cache-2026-12-16.md) left no P1 or P2 open. Its `narrowed` items,
which the owner can undo: no rebuild for the tail's cost alone (A3, D6), and the setting acts as off without a user turn
(B6, D2). The owner chose an opt-in setting (D1) and a user-set assumed cache lifetime that is separate from what a
request asks for (D8). The other decisions are draft defaults until the owner changes them or the run starts.

Sources: the owner's design discussion of 2026-12-15 and 2026-12-16,
[chat-pipeline](../structure/chat-pipeline.md), [server-generation](../structure/server-generation.md),
[structured-memory/read](../structure/structured-memory/read.md), [llm-requests](../structure/llm-requests.md), and a
direct read of the files named below.

## Goal

A keyword that turns a lorebook entry on or off changes the prompt in front of the chat history, so the provider cache
for everything after it is lost. Keep that part of the prompt byte-identical between sends:

- **Separate keyword entries (D1, `split`).** Always-active entries stay in the lorebook card. Keyword entries move
  right before the latest user turn, where changes cost only their own tokens.
- **Snapshot (D1, `snapshot`).** The whole lorebook card is frozen as last built. Newly active entries go before the
  latest user turn. The card is rebuilt on a send on which the cache is lost anyway, or when the lore budget is full.
- **Assumed cache lifetime (D8).** The user sets, per connection, how long the app assumes the provider keeps its cache.
  It never changes a request.
- **What it costs.** Tail entries are never cached and are paid at full price on every send. An entry that stays active
  for long costs more there than in the card, which is what Snapshot is for.
- **Nothing changes by default.** With the setting off, prompts are byte-identical to today's.

## Terms

- **Card**: the template's `lorebook` card and the entries sent there.
- **Tail**: the new entry right before the latest user turn that holds the other active entries.
- **Slot**: one entry of a snapshot, identified by a hash of its activation fields, with a hash of its text as sent.
- **Retained**: a slot whose entry is not active on this send.
- **Rebuild**: making a new snapshot from the entries active on this send.

## Current State

- **Activation keeps no history.** `activateLore` (`shared/lore/activation.ts`) recomputes the active entries on every
  send and returns them by `insertorder`. An entry leaves when its key leaves the scan depth, and a new one can land
  between two others. `@@keep_activate_after_match` and `@@dont_activate_after_match` are the only memory, in chat
  variables. `LoreActive` carries no entry identity and does not say whether the entry is always active.
- **The card sits in the cached prefix.** `assemblePrompt` (`server/src/prompt/assemble.ts`) puts entries with no
  position and no injection into `unformated.lorebook`, and the `lorebook` case of the format pass sends them as
  `static`. In the default template this is before memory and history. Without a template, `formatingOrder` places
  lore after history by default.
- **Entry text is rendered on every send.** CBS, `{{position::}}` and `@@inject_lore` can change an active entry's text
  while the same entries stay active.
- **Automatic markers.** With `automaticCachePoint` on and no `cache` card, markers go on the last leading `static`
  entry, the long-term memory prefix, and the last history entries before the first `volatile` entry. None is placed
  before the card.
- **A volatile lane exists.** Structured Memory inserts `memoryVolatile` at `volatilePlace`, before the latest user
  turn, with section `volatile`.
- **A snapshot pattern exists.** `createPlacementStore` (`placementState.ts`) is a process-local LRU keyed by chat,
  epoch, settings and model. `server/src/prompt/runner.ts` reads it for sends, skips it for previews and OOC, and
  commits after the reply succeeded. `server/src/app.ts` clears it on chat invalidation and epoch change. It stores
  hashes, never prompt text.
- **The assumed lifetime is fixed.** `estimateCacheExpiry` compares the time since `committedAt` with
  `estimatedCacheTtlMs`, 5 minutes. `resolvePlacementPolicy` accepts an override and treats 0 as "no estimate", but the
  runner passes none. `committedAt` is taken after the whole reply was read, while Anthropic counts from the start of
  the request.
- **What requests ask for.** `claude1HourCaching` is one global switch, read only by `server/src/llm/anthropic.ts`.
  OpenRouter chat requests always send a marker without `ttl`.

Inferred, not reproduced: in a template with a `cache` card, a tail can land inside the prefix that the card's last
marker covers, so the next send misses that marker. D2 excludes these templates.

## Decisions

### D1. One opt-in setting in the prompt preset

- `PromptSettings.loreCacheMode?: "split" | "snapshot"` (`shared/prompt.ts`). Missing or unknown means off. No
  migration is needed.
- The prompt preset owns it because the effect depends on that preset's template. A chat gets it through its binding.
- `PromptSettings.svelte` shows a select in the Settings tab: Off, Separate keyword entries, Snapshot. Its help says
  that moved entries read as more recent, that Snapshot can keep an entry after its keyword is gone, and that Claude
  models cache only with Automatic Cache Point on, so without it this setting saves nothing there.
- The key leaves with upstream exports inside `promptSettings`. Upstream ignores it.

### D2. Where it applies

- A shared helper, `loreCacheApplies(template)`, is true when the template has exactly one `lorebook` card, that card
  comes before the first `chat` card, and there is no `cache` card. Otherwise the setting acts as off, and the editor
  says so under the select.
- It does not depend on `automaticCachePoint`. Providers that cache by prefix without markers benefit too.
- On a send whose prompt has no user turn, the setting acts as off and commits nothing. `volatilePlace` would put the
  tail at the end of the prompt there.

### D3. Which entries move

- Only entries the card sends today (`pos === ""`, no injection) with role `system`. Entries with `@@role user` or
  `@@role assistant` stay in the card, after the slots in `snapshot`. `@@depth`, `@@position`, `@@inject_*` and
  description positions do not change.
- `activateLore` returns more about what it already computes, without changing what activates:
  - The scanned entries: each one's activation fields and its content without decorators. `LoreActive` names its entry.
  - `constant` on an active entry: `alwaysActive`, or `@@activate`.
  - `cacheable` on an active entry: false for a `child` entry and for an entry with `@@probability`,
    `@@activate_only_every` or `@@dont_activate_after_match`. `@@exclude_keys` and `@@exclude_keys_all` also make it
    false unless the entry is `constant`, since those skip the key search. Keeping one of these after it turned off
    would contradict its author.
- The server identifies an entry by a hash of its activation fields, numbered when two entries are identical. Scripts
  reorder chat lore when they write it, so a list position would not stay stable.
- `split`: entries that are `constant` and `cacheable` stay in the card. The rest go to the tail.

### D4. The tail

- One `system` entry in section `volatile`, inserted at `volatilePlace` before `memoryVolatile`, so the order is lore,
  memory, user turn. No entry is added when nothing is in the tail.
- The texts keep their order and are wrapped in one fixed tag pair, `<Active Lorebook Entries>`. Templates often wrap
  the card with plain cards, and the tail would otherwise follow the story without a label.
- Card and tail are both counted in the `lorebook` section before history is trimmed. The wrapper is counted too.

### D5. Snapshot reuse and rebuild

A pure function in `server/src/prompt/lorePlacement.ts` takes the previous snapshot, the activation, the rendered
texts, the policy and the time. It returns the card, the tail, the next snapshot and the reason.

On reuse, the card holds the snapshot's slots in their order, retained ones included. Every slot is rendered again on
every send and must match its text hash, so the bytes are the same and a retained entry never carries an old persona
name, toggle or variable. An active slot is rendered from its `LoreActive` prompt, after `@@inject_lore`. A retained slot
is rendered from the scanned content, which never holds an injection. Active entries without a slot go to the tail.

A rebuild drops retained slots and keeps activation order. Which active `cacheable` entries the card takes depends on the
reason:

- `initial`: all of them.
- `entryChanged` alone: only the active slots that still render their recorded text. Nothing joins from the tail.
- Every other reason, also when `entryChanged` applies on the same send: those whose text equals what the last committed
  send carried, in the card or the tail.

The rest go to the tail. Entries that are not `cacheable` always go to the tail.

| Rebuild reason  | Condition                                                                          | Cost                         |
| --------------- | ---------------------------------------------------------------------------------- | ---------------------------- |
| `initial`       | No snapshot under the D7 key                                                       | None, except after a restart |
| `expired`       | The assumed cache lifetime passed (D8)                                             | None if correct              |
| `entryChanged`  | A slot's entry is no longer among the scanned ones, or the slot renders other text | Unavoidable                  |
| `prefixChanged` | The entries before the card differ from the last committed send                    | None                         |
| `memoryRebuilt` | Structured Memory rebuilt its long-term prefix on this send                        | The text before the memory   |
| `overBudget`    | Active plus retained tokens exceed the lore budget                                 | The whole cached prompt      |

- **Decide early, correct late.** `initial`, `expired`, `entryChanged` and `overBudget` are decided right after
  activation, so history trimming counts the right tokens. `memoryRebuilt` is known after the memory step and
  `prefixChanged` at the card in the format pass. Either can still turn a reuse into a rebuild. That only removes tokens
  already counted, and the `lorebook` section count is lowered to match. A prompt without a user turn (D2) is also known
  only once history is built, and is handled at the same point.
- **Changing entries settle in the tail.** An entry whose text changes on every send, by CBS or by a script that rewrites
  it, causes one rebuild and then stays in the tail, because its text never equals the last send's. An entry that
  changed once returns to the card at the next rebuild for another reason, so it breaks the card only once between two
  such rebuilds. Without that limit, several entries that change now and then would take turns breaking it.
- **Retained entries only occupy the prompt.** They do not activate other entries, set chat variables, or count toward
  the "over budget" stop. Lua and slash commands that list active lore do not see them.

### D6. No rebuild for the tail's cost alone

- An entry that stays active can remain in the tail, at full price, until another reason rebuilds the card. A rebuild
  for cost alone would break a live cache, on Claude including the text before the card, and whether it pays back
  depends on how long the session goes on without a pause.
- Slice 4 measures a long session without pauses. A cost rule is added only if that shows it pays.

### D7. Snapshot state

- A process-local LRU store beside `memoryPlacement`, keyed by character, chat, epoch, model and greeting index
  (`fmIndex`), bounded by 256 entries, with the same invalidation hooks. `@@is_greeting` entries depend on the greeting,
  and switching it invalidates nothing today.
- It holds slots (entry hash, text hash, tokens), the text hashes of the last tail, a hash of the entries before the
  card, and the time of the send. It holds no prompt text, like the Structured Memory store.
- It commits where `memoryPlacement` commits, on every successful send, reuse included.
- Previews and OOC read the snapshot without committing. They skip `memoryRebuilt`, because their memory step runs
  without the previous memory snapshot and always reports a rebuild. Preview then shows the card the next send would
  carry, and an OOC question can share the chat's cached prefix.

### D8. Assumed cache lifetime per connection

- `ModelProfile.assumedCacheMinutes?: number` in `MODEL_PROFILE_FIELDS`, edited in `ModelProfileEditor.svelte`. The
  main slot's connection applies.

| Value                | Meaning                                                                                  |
| -------------------- | ---------------------------------------------------------------------------------------- |
| Empty                | 5 minutes. 60 when the main model uses the Claude adapter and `claude1HourCaching` is on |
| Number above 0       | That many minutes                                                                        |
| 0                    | Time never counts as expiry                                                              |
| Negative, not finite | Treated as empty                                                                         |

- It is passed as `estimatedCacheTtlMs`, so Structured Memory uses it at once and D5 uses it later. No request reads it.
- **The app never adjusts it.** Provider-reported cache reads stay a way to check the value.
- The help says what a wrong value does: too short can break a live cache, too long only misses a free rebuild. When
  unsure, a longer value is safer.
- It is fork-only. It goes into `ROOT_ONLY_PROFILE_FIELDS` (no per-preset copy) and `METATRON_ONLY_SETTINGS` (removed
  from the root and reported).

### D9. Elapsed time counts from the request

- The runner takes the time right before each `requestReply` call and commits that instead of the time after the reply.
  The number the user enters then means what provider documentation means.

### D10. Report

- The context report's `lore` gains an optional `cache: { mode, card, retained, tail, reason }` with token counts and
  the D5 reason, without text. The lore row shows the retained and tail tokens when present. Old reports stay valid.

## Order

`1` and `2` are independent, but both edit `src/lang/en.ts` and `src/lang/ko.ts`. `3` needs both. `4` needs `3`.

| Slice | Size    | Depends on | Ships alone                               |
| ----- | ------- | ---------- | ----------------------------------------- |
| 1     | _small_ | none       | Yes, improves Structured Memory           |
| 2     | _hard_  | none       | Yes, `split` removes keyword cache breaks |
| 3     | _hard_  | 1, 2       | Yes                                       |
| 4     | _hard_  | 3          | Measurement only                          |

Workflows: _small_ → `opus-lite`, _hard_ → `opus-workflow`. One slice is one session and one commit.

## Slices

### 1. Assumed cache lifetime per connection (_small_)

Implements D8 and D9.

- Files: `shared/presets.ts`, `shared/database.ts`, `server/src/data/upstream/exportDatabase.ts`,
  `server/src/prompt/runner.ts`, `src/lib/Setting/Pages/Model/ModelProfileEditor.svelte`, `src/lang/en.ts`,
  `src/lang/ko.ts`, `src/ts/storage/tests/presetSchema.test.ts` (it pins the field counts).
- Design:
  - Add the field without a default (`kindsWithoutDefault`), so an empty value survives normalization as missing.
  - Resolve minutes to milliseconds in one server helper. Decide "uses the Claude adapter" with the `claudeMessages`
    condition of `server/src/llm/request.ts`, extracted so both share it. It includes Ollama Cloud in Anthropic format.
  - The editor needs a function binding that stores a cleared box as missing. 0 is a valid value.
- Tests:
  - Normalization keeps 0 and a positive number, and drops a string.
  - Helper: empty, 0, negative, Claude with and without the 1-hour switch, Ollama Cloud in Anthropic format, OpenRouter with the switch on (5 minutes).
  - Runner: the connection's value reaches the memory step, and a reply that streams for longer than the lifetime
    counts from the request's start.
  - Provider bodies are identical for every value.
  - An upstream export does not contain the field at the root or in a preset, and reports it when set.
- Guides: llm-requests, structured-memory/read, persistence.

### 2. Separate keyword entries (_hard_)

Implements D1 to D4, and D10 for `split`.

- Files: `shared/prompt.ts`, `shared/lore/activation.ts`, `shared/contextReport.ts`, `server/src/prompt/assemble.ts`,
  new `server/src/prompt/lorePlacement.ts`, `src/lib/Setting/Pages/PromptSettings.svelte`, `src/lib/ChatScreens/ContextMeter.svelte`,
  `src/lang/en.ts`, `src/lang/ko.ts`.
- Design:
  - Offer only Off and Separate keyword entries. A stored `snapshot` acts as off until slice 3.
  - Insert the tail before `memoryVolatile` is inserted.
- Tests:
  - Off, and a template D2 excludes: the assembled prompt equals today's, for each D2 condition.
  - A plain keyword entry that turns on, turns off, or sorts before an always-active one leaves every entry before the
    tail identical. "Plain" excludes the cases named in Limitations.
  - Each decorator in D3 lands where D3 says. Role, position, depth and injection entries do not move.
  - Tail placement with and without `memoryVolatile`, on the first message of a chat with and without a greeting, on
    Continue, and with `sendChatAsSystem`. A prompt without a user turn equals today's.
  - Automatic markers stay before the tail, within four.
  - Section tokens match the recount, and the "over budget" stop is unchanged.
- Guides: chat-pipeline, server-generation, settings-i18n, persistence.

### 3. Snapshot (_hard_)

Implements D5 to D7, and D10 for `snapshot`.

- Files: `server/src/prompt/lorePlacement.ts`, `server/src/prompt/assemble.ts`, `server/src/prompt/runner.ts`,
  `server/src/app.ts`, `server/src/jobs/runSetup.ts`, `src/lib/Setting/Pages/PromptSettings.svelte`, `src/lang/en.ts`,
  `src/lang/ko.ts`.
- Tests:
  - The pure function: every reason in the D5 table alone, and the order of reasons when several apply.
  - Reuse sends the same card bytes after an entry turns off, after a new one turns on, and on a reroll.
  - A rebuild with nothing new, nothing retained and the same activation order produces the same bytes.
  - An entry whose text changes on every send causes one rebuild and is then in the tail, once for CBS and once for a
    script that rewrites and reorders chat lore. An entry that changes once returns to the card at the next rebuild
    for another reason.
  - Three always-active entries that change on different sends each break the card once, not repeatedly.
  - A steady `@@inject_lore` into a slot causes no rebuild. One that stops while its host is retained causes one.
  - Editing, deleting or turning off a retained entry removes its old text on the next send. So does changing the persona
    name, a toggle or a variable the retained entry renders.
  - Adding, removing or reordering other entries disturbs no slot.
  - Two greetings with their own `@@is_greeting` entries never appear together.
  - No commit on a failed, stopped, previewed or OOC request. With Structured Memory on, Preview and OOC show the reused
    card.
  - A late rebuild lowers the `lorebook` section count, and section tokens match the recount.
  - Chat invalidation, epoch change, model change and the store bound.
- Guides: chat-pipeline, server-generation, structured-memory/read.

### 4. Replay comparison (_hard_)

- Extend the cache replay harness (`server/src/tests/fixtures/memory/structured/cacheReplay.ts`) with a lorebook whose
  keys come and go. The harness stubs `activateLore` with no entries, makes `parse` the identity and commits placement
  itself, so it first needs real activation, CBS and the lore snapshot commit.
- Compare off, `split` and `snapshot` over the same turns, for Anthropic and OpenAI request bodies: with pauses longer
  than the lifetime, and in one long session without pauses (D6).
- Report prefix reuse and estimated cost per mode in `docs/reports/measurements/server/`, and add its row to the
  folder's README. Tell the owner before the plan closes if `snapshot` does not beat `split` on a lore-heavy chat, or if
  the long session would gain from a rebuild for cost.

## Checks

- Every slice: `pnpm check:changed`, its focused tests, `pnpm --silent test:agent --changed`, `pnpm format:changed`, and
  `pnpm check:docs` when a guide changed.
- Slices 2 and 3 touch `shared/` and `server/`: also run the bare `pnpm test:agent` before landing.
- V6: the two tests that show the defect must fail without the change: a keyword entry changing the prefix (slice 2)
  and an entry turning off changing the card (slice 3).

## Limitations

- **Moved entries weigh differently.** Text near the end of the prompt tends to influence a reply more, and
  `insertorder` no longer orders entries across card and tail.
- **Retained entries can be off topic** for as long as the cache is assumed alive. The lore budget bounds them.
- **A long session without a pause** can keep an active entry in the tail at full price (D6).
- **A keyword entry can still change the card** when it uses `@@inject_lore` into an entry there, fills a
  `{{position::}}` there, or takes the budget of an always-active entry with `@@ignore_on_max_context`.
- **Always-active entries with changing CBS** still break the cache in `split`. `snapshot` moves them to the tail after one rebuild.
- **Other memory text is separate.** `memoryRebuilt` covers only Structured Memory's long-term part. When its mid-term
  part or another memory algorithm changes its text, the history cache is lost, and Snapshot protects only the text
  before the memory.
- **History trimming is separate.** When the context is full and old messages drop on every send, the history cache is
  lost whatever the lorebook does.
- **The cache warmer is not considered.** With `claudeRetrivalCaching` on, the cache can outlive the empty-value
  default. A user can enter a longer lifetime.
- **Retries and tool calls** inside one reply send later requests that refresh the cache. D9 counts from the first, so
  the estimate can be early.
- **A stopped reply commits nothing,** although the provider may have cached its prompt. The next send decides from the
  older snapshot. An OOC question also refreshes the cache without committing, so the next send can count the lifetime
  from too early.
- **An OOC question about an older point** can carry retained entries from after that point.

## Not In This Plan

- Changing what requests ask for: a per-connection `ttl`, or 1-hour markers through OpenRouter.
- Templates with a `cache` card, several `lorebook` cards, or the card after history.
- `@@depth`, `@@position`, injected and description entries, and entries with a user or assistant role.
- Learning the lifetime from reported cache reads.
- An extra marker before the card.
- A rebuild for the tail's cost alone (D6), unless slice 4 shows it pays.

## Manual Checks

With a real provider, one chat whose lorebook has both always-active and keyword entries:

- Send a keyword that turns on an entry, then one more message. In the Prompt Cache Inspector, the first break is not in
  the system part, and reported cache reads include the history.
- In `snapshot`, wait longer than the assumed lifetime and send. The tail entries are now in the card.
- Compare a few replies with the setting off and on for tone and for lore being quoted too literally.
