# Lorebook Prompt Cache Plan audit, 2026-12-16

- Plan: `docs/plan/lorebook-prompt-cache.md`
- Commit audited: `04a241abd`. The plan itself was uncommitted in the working tree in both turns.
- Mode: `full`, then one confirmation turn over the changed sentences.
- Model: one Claude Fable sub-agent with a fresh context and read-only instructions, at the owner's request in place of
  a Codex auditor. It took 2 turns, about 13 minutes. It ran no test suite, build, type check or provider request. The
  drafting session opened the cited code for every P1 and P2 before changing the plan.

**No P1 or P2 is open.** The first turn filed one P1, six P2, eleven P3 and two unverified items. The confirmation turn
confirmed the corrections and filed one P2 (`N1`) about the rule that had fixed `A1` and `A2`. `N1`'s replacement text was
applied after that turn. The drafting session reproduced its numbers with its own model of the rule, but no auditor
read the applied text again.

Calls of the drafting session that the owner can undo, named in the plan's `Status:` line:

- **A3 (`narrowed`)**: the plan no longer rebuilds the card because the tail has become expensive. In a long session
  without a pause, an entry that stays active can stay in the tail at full price. Slice 4 measures whether a rule pays.
- **B6 (`narrowed`)**: on a send whose prompt has no user turn, the setting acts as off, so that send gets no benefit.

## Counts

| Severity   | First draft | Filed about the corrections | Open now |
| ---------- | ----------: | --------------------------: | -------: |
| P1         |           1 |                           0 |        0 |
| P2         |           6 |                           1 |        0 |
| P3         |          11 |                           0 |        0 |
| unverified |           2 |                           0 |        1 |

## P1

- **A1** (`outcome`, introduced, `fixed in plan`). D5 cleared an entry's "unstable" mark when the entry was edited. Lua
  `upsertLocalLoreBook` (`server/src/lua/bindings.ts:1910-1956`) and the trigger effect `v2ModifyLorebookByIndex`
  (`server/src/prompt/triggers.ts:1878`) edit an entry each time they run. Trigger: a card whose script rewrites a
  status entry after each reply, with Snapshot on. Every send rebuilt the card. D5 now puts an entry in the card only
  when its text equals the last committed send's.

## P2

- **A2** (`outcome`, introduced, `fixed in plan`). The same mark kept an entry that changed once in the tail for good.
  Covered by the rule of `A1`, then by `N1`.
- **A3** (`method`, introduced, `narrowed`). D6's running sum ignored history growth and the text before the card. Its
  example said send 38. With 700 tokens of new history per send it fires near send 300, and with 900 never. D6 now
  states that there is no such rule.
- **A4** (`method`, introduced, `fixed in plan`). A preview passes no previous memory snapshot
  (`server/src/prompt/runner.ts:1665`), so its memory step always reports a long-term rebuild and Preview could never
  show the reused card. Previews and OOC now skip `memoryRebuilt`.
- **A5** (`method`, introduced, `fixed in plan`). `ROOT_ONLY_PROFILE_FIELDS` still exports a field at the root
  (`server/src/data/upstream/exportDatabase.ts:207-211`). The field also goes into `METATRON_ONLY_SETTINGS`.
- **A6** (`outcome`, introduced, `fixed in plan`). `@@is_greeting` reads `fmIndex` (`shared/lore/activation.ts:495-504`),
  and switching the greeting invalidates no chat. Trigger: send under one greeting, delete the exchange, switch, send
  again. Lore of both greetings was sent. `fmIndex` is now in the store key.
- **A7** (`outcome`, introduced, `fixed in plan`). Claude blocks get `cache_control` only from a `cachePoint`
  (`server/src/llm/anthropic.ts:216-345`), and Automatic Cache Point is off by default. The setting's help now says so.
- **N1** (`outcome`, introduced, `fixed in plan`, filed in the confirmation turn). An `entryChanged` rebuild took back
  every entry that had not changed since the last send, so several always-active entries that change now and then took
  turns breaking the card. With five entries that each change on one send in four, a model of 40 sends gives 22 breaks,
  and 4 with the narrowed rule. An `entryChanged` rebuild now takes nothing from the tail.

## P3

All are `fixed in plan` except `B6`, which is `narrowed`.

- **B1, B2**: the Goal left out the `overBudget` rebuild and that the tail is paid at full price.
- **B3**: `@@exclude_keys` made an always-active entry uncacheable, although it never turns one off.
- **B4**: three ways a keyword entry can still change the card were missing from Limitations.
- **B5**: "uses the Claude adapter" missed Ollama Cloud in Anthropic format (`server/src/llm/request.ts:655-662`).
- **B6**: without a user turn, `volatilePlace` can return the end of the prompt.
- **B7**: other memory text that changes between sends also loses the history cache.
- **B8**: `memoryRebuilt` is known after the memory step, not only at the card.
- **B9**: slice 1 left out `src/ts/storage/tests/presetSchema.test.ts`, which pins field counts.
- **B10**: the replay harness stubs activation and CBS, so slice 4 is _hard_.
- **B11**: `loreCacheMode` leaves with upstream exports inside `promptSettings`.

## Unverified

- **U1** (`fixed in plan`). D7 had OOC ignore the snapshot, which would send a different card from the chat's. OOC now
  reads it without committing. Confirmed by reading. No request bodies were compared.
- **U2** (open). How many cards rewrite lore from scripts on every turn. The plan no longer depends on the answer.

## Added by the drafting session

- The store holds hashes instead of rendered text, and every slot is rendered again on each send. The auditor confirmed
  by reading that an inactive entry renders the same way and writes no variable, and that only the `LoreActive` prompt
  holds an injection. D5 now says which text each kind of slot is rendered from.
- An entry is identified by a hash of its activation fields, the auditor's alternative to a list position.
