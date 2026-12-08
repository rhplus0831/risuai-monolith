# Character Versions and Per-Chat Version Pinning Plan audit, 2026-12-08

- Plan: `docs/plan/character-versions.md`
- Commit audited: `6b5253a8d`. The confirmation turn read the uncommitted corrections in the working tree.
- Mode: `full`, then one read-only confirmation turn over the changed sentences. No fresh view was needed: the one P1
  the confirmation turn filed (A14) was closed with the auditor's own suggested correction, which removes the mechanism
  it is about.
- Model: GPT-6-Astra (`xhigh`, read-only, 2 turns, about 25 minutes and 9.6 M tokens), Astra at the owner's pick
  because the plan crosses `shared/`, `server/`, and the client; `read_only_violation: false` after both turns. The
  auditor ran no tests and no application process.

**No P1 is `open`.** The four P1 findings of the first turn were closed (two by narrowing the merge and the duplicate,
two by naming the consumers the plan missed), and the confirmation turn confirmed eleven of thirteen corrections. It
disputed **A6** (the VITS model has card import, export, and backup consumers besides TTS, so the Limitation had to
say more) and **A9** (zero messages does not mean nothing worth keeping), and filed **A14** (P1) about the automatic
source trash the first correction had introduced. A6's Limitation and A14's correction were then written in the
auditor's words, after the last turn, so they were not read again.

Calls of this session that the owner can undo, each listed in the run's confirmation:

- **A1, A9, A14 (`narrowed`)**: the merge copies no chat from the source character and writes nothing to it. The
  source stays in the catalog with its chats, checkpoints, and memory; after a successful merge the dialog offers the
  existing Character Trash action for it. The plan no longer promises moving the source's chats into the target, nor
  trashing the source automatically.
- **A4 (`narrowed`)**: duplicating a character that has versions copies its head without `versions` and only its
  unpinned chats, with a notice. The plan did not speak of duplication; it no longer leaves it undefined.
- **A6 (`narrowed`)**: `ttsMode` and `vits` are head-local, and D3's TTS rule is gone. The plan no longer promises a
  pinned chat speaking with its snapshot's VITS model; a merge does not install the source card's VITS model, snapshots
  keep none, and a cloned-out snapshot has none to export.
- **A7 (`narrowed`)**: "read-only" is the product's promise (no UI and no lifecycle route edits a snapshot). The plan
  no longer promises server-enforced immutability against hand-made generic resource requests; a snapshot removed that
  way reads as `characterVersionGone` / `삭제됨` and the chat can be switched.
- **A13, D8 (`narrowed`)**: partial native archives select snapshot assets by the same categories they select for head
  characters (today the profile image). The plan no longer promises every snapshot asset in a partial archive; full
  archives keep them all.

## Counts

| Severity   | First draft | Filed about the corrections | Open now |
| ---------- | ----------- | --------------------------- | -------- |
| P1         | 4           | 1                           | 0        |
| P2         | 6           | 0                           | 0        |
| P3         | 3           | 0                           | 0        |
| unverified | 0           | 0                           | 0        |

## How it went

1. **Audit.** Astra found the Current State right apart from one sentence (A12) and confirmed most of the storage
   premises: `resources`, chats, messages, memory, and checkpoints share one SQLite connection, so one transaction can
   span them; the named fences exist; `groupArchived` and `chatLoreOverrideOrphaned` are existing spellings;
   `METATRON_*_FIELDS` are removal lists, so D2 and D8 agree; card exports build card objects from explicit head fields;
   `assetLifecycle` already walks every kind. Its findings were about the new mechanisms: the copy of the source's
   chats (A1: a `saying` rewrite breaks Structured Memory evidence hashes, and the copy list left out runs, rollups,
   and checkpoints), consumers the plan did not name on both sides (A2, A3), the duplicate and a versioned source
   (A4), boot enumerating every registered kind (A5), the TTS overlay rule (A6), generic routes bypassing the
   lifecycle (A7), greeting remapping tied to pruning (A8), the placeholder predicate (A9), and absent optional fields
   in a shallow overlay (A10).
2. **First attempt.** Four P1s, two of them (A1, A4's second part) plus A9 on D4's chat copy, so the copy was removed
   rather than repaired. A2 and A3 were re-classed `method` (a set of callers the plan missed) and answered by naming
   the consumers in D6, D7, and slices 3 and 4. The confirmation turn confirmed A1 to A5, A7, A8, and A10 to A13,
   disputed A6 and A9, and filed A14.
3. **After the last turn.** A14's "cheapest rule" (leave the source in the catalog and let the existing Character
   Trash action clean up) replaced the automatic trash; A6's Limitation now names the import, export, and snapshot
   consequences; the four "Noted" lines were applied (the `addChats` anchor in `src/ts/characters.ts:515`, the
   missing-snapshot switch as an exception to awaiting the resolved card, the duplicate's fresh default chat, and the
   two-tab manual check). The identifiers these rely on were read in the source before the commit: `addChats` at
   `src/ts/characters.ts:515`; the card importer's `vits` handling at `src/ts/characterCards.ts:1224` and `:1251`;
   `changeCharacterTrash` at `server/src/data/resourceStore.ts:3526`.

## Findings

### P1

- **A1 — The chat copy invalidates Structured Memory evidence.** Auditor's class `outcome`, introduced. D4 step 4
  copied the source's chats with `message.saying` rewritten to the target, while memory hashes v2 and v3 include
  `saying` (`shared/structuredMemory.ts:2713`, `:2726`), so `reconcileMemoryEvents` would mark copied events stale
  (`:2874`); the copy list also left out `memory_runs`, `memory_run_rollups`, and checkpoints
  (`server/src/data/memoryStore.ts:563`). Trigger: chat with the imported character, record memory, merge it.
  **Narrowed** (confirmed): the merge copies no chat (D4 step 4, Limitations).
- **A2 — Server overlay coverage missed direct head reads.** Re-classed `method` (callers the plan missed).
  `commitWindow` rereads the head's greeting (`server/src/prompt/memory/structured/writer.ts:697`, `window.ts:498`);
  `rebuild.ts:974` and `:1049`, chat-scoped auxiliary requests (`server/src/llm/requests.ts:1470` through
  `settings.ts:125`), MCP getters (`server/src/mcp/internal.ts:189`), and `refreshCharacter`'s head-revision early
  return (`server/src/jobs/jobScope.ts:1018`) read the head directly. **Fixed in plan** (confirmed) and a slice note
  for slice 3: D6 and slice 3 name them, and the `transform.ts` fast probe.
- **A3 — Client readers left pinned chats on the head.** Re-classed `method`. `chatVar.svelte.ts:15`,
  `parser.svelte.ts:1214`, `ChatBody.svelte:73`, `ChatScreen.svelte:29`, `LoreOverrideList.svelte:61`,
  `LoreBookData.svelte:92`, `translator.ts:1009`, `jobChannel.ts:988` and `:1062`, and the tab MCP host
  (`src/ts/process/mcp/risuaccess/host.ts:35`) read the head; D7's loading fallback could serve actions such as the
  synchronous `refuseOrphanedOverrides` (`src/ts/process/loreOverrides.ts:43`). **Fixed in plan** (confirmed) and a
  slice note for slice 4: D7 names them, the fallback is display-only, actions await the resolved card; automatic TTS
  needs no chat identity once `vits` is head-local (A6).
- **A4 — Duplicate and versioned sources had no ownership policy.** `outcome`, introduced. `duplicateCharacter` clones
  every field and chat metadata (`src/ts/characters.ts:898`, `:997`), so a duplicate would keep `versions` and pins to
  the original's snapshots; a versioned source's pinned chats would have been unpinned by the copy. **Narrowed**
  (confirmed): D5's Duplicate bullet; the second part is moot with A1; the resolver also checks the snapshot's
  `characterId` (**fixed in plan**).
- **A14 — Automatic source trash could expire saved history.** Filed by the confirmation turn, `outcome`, introduced
  by the first correction. A source with zero current messages can still hold checkpoints and memory
  (`server/src/data/checkpointStore.ts:60`), which the purge deletes with its chats
  (`server/src/data/characterTrashPurge.ts:35`, `server/src/data/chatStore.ts:4054`). Trigger: save a checkpoint,
  delete the transcript, merge, do not restore within three days. **Narrowed** in the auditor's words, not read again:
  the merge writes nothing to the source; the dialog offers the existing Character Trash action.

### P2

- **A5 — Registering the kind puts it in boot.** `method`, introduced. Both boot paths enumerate
  `Object.values(RESOURCE_KIND)` (`src/ts/storage/bootCache.ts:258`, `src/ts/bootstrap.ts:92`), and `"eligible"` does
  not leave a kind out (`shared/resources.ts:405`). **Fixed in plan** (confirmed) and a slice note for slice 1: a
  shared boot-kind list without `characterVersions`, also followed by `util/playwright/checkBootCache.mjs` and
  `measureBoot.mjs`.
- **A6 — The TTS overlay rule overrode Disabled and mismatched models.** `outcome`, introduced. `""` is the selector's
  Disabled (`src/lib/SideBars/CharConfig.svelte:1045`); `runVITS(undefined)` picks a default model
  (`src/ts/process/transformers.ts:153`). **Narrowed**: mode and model head-local. The confirmation turn disputed the
  first Limitation as TTS-only, citing card import (`src/ts/characterCards.ts:1344`), export (`:1916`, `:2241`), and
  backup readers (`src/ts/storage/snapshots.svelte.ts:244`, `server/src/data/upstream/assetReferences.ts:59`); the
  Limitation now names those consequences, in the auditor's words.
- **A7 — Generic routes bypass the archive's read-only promise.** `method`. PUT and DELETE dispatch to any registered
  kind (`server/src/routes/resources.ts:552`, `:599`). **Narrowed** (confirmed): read-only is the product's promise.
- **A8 — Greeting remap tied to pruning; activation had none.** `outcome`, introduced. `fmIndex` selects by position
  (`shared/greetings.ts:1`), and an unmatched override is refused at generation
  (`server/src/jobs/generationJobs.ts:2515`). **Fixed in plan** (confirmed): one greeting transition helper for merge,
  activation, and the binding switch; activation without pinning takes the same orphan refusal or prune flag, and
  chats pinned to the promoted snapshot stay pinned.
- **A9 — The placeholder predicate did not mean untouched.** `outcome`, introduced. Chat settings such as bindings and
  toggles live outside the predicate (`shared/database.ts:1425`, `:1474`, `:1503`). First **narrowed** to a trash
  predicate, which the confirmation turn disputed (A14); **moot** once the merge writes nothing to the source.
- **A10 — A shallow overlay lets newer optional fields show through.** `method`. Normalization keeps absent optional
  fields absent (`shared/characters.ts:185`). **Fixed in plan** (confirmed): field-domain replacement, absence
  included, for the overlay, merge, and activation.

### P3

- **A11 — D1's field split omitted five fields.** `type`, `chats`, `chatPage`, `reloadKeys`, `notes`
  (`shared/characters.ts:200`, `src/ts/storage/records.svelte.ts:109`). **Fixed in plan** (confirmed): classified, and
  head-local settings and linked module contents stated as live; `structuredMemoryInstructions` named as a deliberate
  exception (`src/ts/characterCards.ts:1467`).
- **A12 — Current State overgeneralized `prepareNewCharacter`.** It keeps a supplied id and chats
  (`src/ts/storage/characterStore.svelte.ts:150`). **Fixed in plan** (confirmed).
- **A13 — Slice manifests omitted consumers, contract tests, and guides.** The exact kind list
  (`server/src/tests/kinds.test.ts:53`) and checkpoint table (`server/src/tests/chatCheckpoints.test.ts:636`), the
  store helpers, the resolver path, the language files, and the guides each slice changes. **Fixed in plan**
  (confirmed); the named production files of slices 2 and 3 stay disjoint. D8's partial-archive promise **narrowed**
  (confirmed) to the categories partial archives select today (`shared/backups.ts:16`).

## Noted, not recommended

None filed. The confirmation turn's four "Noted" lines were applied (see How it went).

## Re-check list

The plan touches the feed and the resource store. Astra cited each entry: `patchMessage` closes a fence
(`server/src/data/chatStore.ts:3215`, `:3249`); the three chat feed forms and the manifest fallback (`:2390`, `:2503`);
`STORE_TABLES_SQL` only on a fresh database (`server/src/data/resourceStore.ts:4742`); `sendText` delivery
(`server/src/jobs/generationJobs.ts:1100`, `:1115`). With no chat copy, a merge publishes resource changes and
pin-only metadata deltas, which fit the per-entry 64 KiB and per-publication 256 KiB budgets
(`shared/resources.ts:601`).
