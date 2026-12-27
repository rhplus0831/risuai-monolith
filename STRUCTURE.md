# STRUCTURE

RisuAI Monolith (formerly RisuAI metatron) is a Svelte 5 and TypeScript client. Both the browser app and the PWA use the
Hono/Node self-host server.

## Agent Read Protocol

1. For edits, read [Repository-Wide Invariants](#repository-wide-invariants), then choose the relevant guide(s) by
   [task](#choose-by-task) or `pnpm docs:owner <path>`. A folder opens its topic index. For questions and design
   discussions, use the [Answer Protocol](#answer-protocol).
2. Start with `Scope`, then the relevant `Invariants`, `Recipes` and `Tests`. Search with `pnpm docs:find <term>` or
   `pnpm docs:find --guide <area> <term>`.
3. `pnpm docs:read <guide>` shows headings and sizes. Append quoted headings for sections. Across guides use
   `pnpm docs:read "guide:heading" "other-guide:heading"`. [AGENTS.md](AGENTS.md) (`CLAUDE.md`) sets guide reading
   guidelines.
4. Follow `Files` to source contracts and `Coupling` to affected guides.
5. Confirm identifiers with `rg -n "<identifier>" <path>`.
6. After source edits run V1 and focused checks.
7. Update guides and ownership when paths or contracts change. For documentation edits follow
   [Doc Maintenance](docs/structure/README.md#update-and-verify-a-guide), format changed files and run
   `pnpm check:docs`.

## Answer Protocol

1. For each area you describe, read a relevant guide section. Route again for areas you have yet to open this session.
2. Verify behavior and recommendations at the consumer on the path in question. Passing a manifest, hook list, flag or
   option shows only what was supplied.
3. Separate observation from inference, state unverified assumptions alongside recommendations that depend on them, and
   cite `file:line` for key code claims.

## Repository-Wide Invariants

### Tooling

- T1. Follow `package.json` for pnpm (`packageManager`) and Node (`engines`). The server uses Node type stripping.
- T2. Vite and Vitest resolve `src/...` to `/src`. Client and strict server compile `shared/`. Use relative `.ts`
  imports, `import type` and erasable TypeScript there. Keep DOM types and runes in the client.
- T3. Use runes in `*.svelte` and `*.svelte.ts`. Preserve legacy store boundaries.
- T4. Format with `pnpm format:changed --write` or `pnpm exec prettier --write <files>`. Before committing run
  `pnpm format:changed`. For Prettier config or version changes also run `pnpm format:check`.
- T5. Describe current behavior and rationale in comments, test titles, identifiers and filenames. Keep plan, phase,
  slice, stop, and audit labels in commits or the [plan archive](docs/archived-plan/README.md).

### Verification

- V1. Run `pnpm check:changed`, focused tests, and `pnpm --silent test:agent --changed` (`pnpm check` for config/deps;
  bare `pnpm test:agent` for runtime cross-layer edits or `stage`/`main`; type-only `shared/` edits may stay on
  `--changed`); after test-only edits, `pnpm check:changed` and that file. Run affected slow/browser specs, and
  `pnpm build` for build edits. [Recipes](docs/structure/test-harness.md#recipes).
- V2. Colocate `*.test.ts` or use a sibling `tests/` directory.
  [Vitest](docs/structure/test-harness.md#vitest-config-and-setup) defaults to happy-dom. Select Node with
  `@vitest-environment node`.
- V3. Control clocks and synchronization. Keep gate tests independent of elapsed time, CPU speed and scheduling. Tag
  real deadline and performance tests `slow`. Cover plausible regressions. See
  [test rules](docs/structure/test-harness.md#test-rules).
- V4. When renaming, removing, or changing signatures of product exports or files, `rg` across the codebase and `docs/`
  and update consumers, source-text readers, and guides.
- V5. Mark skipped or blocked checks unverified.
- V6. Cover bug fixes with a regression test (reproducing first when practical). Break the guarded path only when a new
  test could pass vacuously.
- V7. Mock process and I/O boundaries. Share repeated module mocks through
  [typed factories](docs/structure/test-harness.md#mock-factories) in `tests/`. Check defaults against the module's
  exports with `satisfies`.
- V8. Keep test imports out of product code and test helpers in `tests/`. Run `pnpm check:tests` after adding, moving or
  tagging tests.
- V9. Read source with `node:fs` in tests. Vite `?raw` adds it to the module graph.

### Data and persistence

- D1. Edit the tab's settings views, character records and chat store. Legacy `Database` snapshots are detached. Bind
  through getters/setters or synchronized copies. Route chat writes through `chatStore.svelte.ts`.
  [Pin chats](docs/structure/chat-store.md#pins-and-eviction) before loading. Keep the pin, `Chat.id` and
  `Message.chatId` across awaits. In a [window](docs/structure/chat-store.md#selection), `message` starts at
  `chatCoordinates(ref).startIndex`. Call `ensureFullChatLoaded` before reading or replacing the whole history.
- D2. Give each persisted field a shared type and owning record. Map settings in `shared/sections.ts` and normalize in
  `server/src/data/normalize/`. Default missing chat and message fields. Sends resolve the
  [chat binding](docs/structure/chat-metadata.md#chat-binding) through `resolveChatBinding`, with no fallback. Write the
  flat model roots (`aiModel`, `subModel`, `seperateModels`) through `writeModelRoot`. See
  [model-root writes](docs/structure/llm-requests.md#compatibility-model-root-writes).
- D3. Preserve persisted spellings, including `seperateModels`, `seperateParameters`, `moduleIntergration`, and
  `PresensePenalty`.
- D4. Resource writes carry revision and epoch. Group fields that must merge together in `src/ts/storage/recordMerge.ts`
  ([conflicts](docs/structure/resource-sync.md#conflicts)). Follow `ChatOp` revision rules in `shared/chats.ts`,
  preserve optimistic IDs and refuse append collisions. Use `characterStore` for structural writes and validate external
  mutations. See [chat store](docs/structure/chat-store.md).
- D5. Keep client/server imports and formats aligned for [cards](docs/structure/characters-modules.md#card-formats),
  modules, presets, translator presets and plugins. Preserve persisted discriminators.
  [LLM descriptor codes](docs/structure/llm-requests.md#invariants) are append-only.
- D6. All [groups](docs/structure/characters-modules.md#archived-groups) are archived. Preserve and normalize them. Keep
  list, selection, plugin and MCP filters, order repair and server rejection of group owners.
- D7. Block jobs and ordinary writes for a [trashed chat](docs/structure/server-resources.md#chat-trash). Exclude it
  from active lists and search. Use Chat Trash for deletion and retention.
  [Card merge and activation](docs/structure/server-resources.md#character-version-store-side) can still update version
  pins, greeting indices and lore overrides in trash.

### Platform and network

- P1. The self-host server and Vite dev inject `globalThis.__NODE__`. Keep `isNodeServer` guarding the boot import in
  `src/main.ts`. See [boot](docs/structure/app-shell.md#boot).
- P2. Generation jobs run on the server and plugin providers in the owner's tab.
  [Tab model requests](docs/structure/llm-requests.md#request-routing) use the server except for Plugin and WebLLM. The
  tab writes `llmSecrets` and `secrets` and reads only [masked status](docs/structure/llm-credentials.md#invariants).
  Use `auxFetch` for stored credentials and [`globalFetch` or `fetchNative`](docs/structure/network-jobs.md#invariants)
  otherwise.

### Security

- S1. Sanitize untrusted HTML before `{@html}`. `ParseMarkdown` sanitizes normal output. After `notrim` or later HTML
  transforms, apply `trimMarkdown` or `trimMarkdownSharingStyles` to the final chat HTML. Respect safe boot's `css`
  switch for custom CSS and GUI HTML. See [sanitizing](docs/structure/cbs-rendering/display.md#invariants) and
  [safe boot](docs/structure/app-shell.md#safe-boot).
- S2. Preserve character, module, and trigger `lowLevelAccess` checks on server Lua network/LLM calls and low-level
  trigger effects. See [scripts and triggers](docs/structure/scripts-triggers.md#invariants).
- S3. `scopeCss` drops unapproved CSS `@import` hosts. A component that renders chat CSS re-renders when
  `cssImportPolicyVersion` changes. See [CSS imports](docs/structure/cbs-rendering/display.md#shared-styles).
- S4. Route client traces of prompts, replies, files and request bodies through `debugLog`
  (`src/ts/diagnostics/debugLog.ts`). Keep these traces out of `console.log`. Never print credentials. Use
  `console.debug` for server request and chat-text logs. See [debug output](docs/structure/diagnostics.md#invariants).

### UI

- U1. Use [theme tokens](docs/structure/ui-theming.md#theme) from `src/styles.css` for backgrounds, text and borders.
  They support opacity modifiers.
- U2. Add visible strings to `src/lang/en.ts`. Import `{ language }` from `src/lang`. Follow [UX copy](docs/ux-copy.md)
  and [languages](docs/structure/settings-i18n.md#languages).
- U3. Use `src/ts/alert.ts` for errors and confirmations.
- U4. Change stores and let the [router](docs/structure/app-shell.md#url-routes) mirror settled state. Switch with
  `selectCharacter(chaId)` (`null` for home). Carry stable IDs across awaits.
- U5. `selection.characterId` and `selectedCharacter()` identify the head. Display `effectiveCharacter(ref)`. It can
  fall back to the head when a [pinned card](docs/structure/persistence.md#character-versions) is unavailable. Use
  `resolveEffectiveCharacter(ref)` before acting.

### Release

- R1. When the [upstream compatibility release](docs/backlog/upstream-ledger.md) advances, update `version.json`
  `version` and `appVer` in `src/ts/storage/database.svelte.ts` together. Only the owner raises
  [`metatron`](docs/structure/build-test-platforms.md#state).

## Choose By Task

### Chat, models and memory

| Task                                                                                                  | Guide                                                           |
| ----------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| Send, preview, reports, lore activation and stops, Draft/BTW hooks, commands, rerolls, search, inlays | [chat-pipeline](docs/structure/chat-pipeline.md)                |
| Dynamic slots, lore cache, prefix reuse, compaction, provider cache markers                           | [dynamic-prompt](docs/structure/dynamic-prompt.md)              |
| OOC questions, answer paths, partials, pruning, toggles, panel and `/api/ooc/answer`                  | [ooc-session](docs/structure/ooc-session.md)                    |
| Models, slots, profiles, providers, interception, retries, streaming, checks, standalone requests     | [llm-requests](docs/structure/llm-requests.md)                  |
| API Keys, bindings, write-only secrets, auxiliary `/proxy2` requests, redaction                       | [llm-credentials](docs/structure/llm-credentials.md)            |
| Token counts, tokenizer selection, cache, workers and playground                                      | [tokenizers](docs/structure/tokenizers.md)                      |
| Per-chat HypaV3 and Structured Memory, trim confirmation, background tasks                            | [memory](docs/structure/memory.md)                              |
| Embedding processors, vector cache, credentials, local Transformers.js models and playground          | [embeddings](docs/structure/embeddings.md)                      |
| Structured Memory, Pages, Facts, Relationships, Threads, Timeline, writer, lanes, receipts, rebuild   | [structured-memory](docs/structure/structured-memory/README.md) |
| CBS, Markdown, sanitizing, variables, partial edit, highlighting, display and server transforms       | [cbs-rendering](docs/structure/cbs-rendering/README.md)         |
| Translation providers, translator presets, stored translations and bilingual display                  | [translation](docs/structure/translation.md)                    |
| TTS, image generation, media compression, auxiliary model selector and media playgrounds              | [media-aux](docs/structure/media-aux.md)                        |

### Client, content and extensions

| Task                                                                                                | Guide                                                            |
| --------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Boot, safe boot, window errors, routes, URL/history, stores, flags, hotkeys, home, version          | [app-shell](docs/structure/app-shell.md)                         |
| Chat layout, composer restore, suggestions, send keys, Stop, busy state, meter, jumps, screenshots  | [chat-screen](docs/structure/chat-screen.md)                     |
| Sidebar, branches, memos, progress, catalog, favorites, recent chats, folders, GUI, popups, theme   | [ui-theming](docs/structure/ui-theming.md)                       |
| Transcript rows, mounting, reader lock, scroll anchors, message edits, selection and memos          | [chat-transcript](docs/structure/chat-transcript.md)             |
| Settings registry, navigation, search, presets, prompt editor, input hooks, request rules and i18n  | [settings-i18n](docs/structure/settings-i18n.md)                 |
| Character cards, versions, merge, trash, archived groups, chat files, modules, personas and imports | [characters-modules](docs/structure/characters-modules.md)       |
| Lorebook editor tabs, lists, filters, bulk actions and chat lore overrides                          | [lorebook-editor](docs/structure/lorebook-editor.md)             |
| Asset URLs, thumbnails, queues, batches, signed loads, verification, mark and sweep, cleanup        | [assets](docs/structure/assets.md)                               |
| `globalApi`, writers, downloads, chat fold, utilities, alerts, toasts, reload notices, Iris         | [global-api](docs/structure/global-api.md)                       |
| Regex, trigger v2, Lua editors, script engines and server command effects                           | [scripts-triggers](docs/structure/scripts-triggers.md)           |
| Plugin v3 install, uninstall, device switches, sandbox, host API, hooks, permissions, reload        | [plugin-sandbox](docs/structure/plugin-sandbox.md)               |
| `pluginStorage`, `getLocalPluginStorage()`, `safeLocalStorage` and write expectations               | [plugin-storage](docs/structure/plugin-storage.md)               |
| Plugin database, character and chat APIs, detached reads, archived groups, list reconciliation      | [plugin-data-access](docs/structure/plugin-data-access.md)       |
| Per-chat plugin sandboxes, job hook bindings and instance-local storage keys                        | [plugin-chat-instances](docs/structure/plugin-chat-instances.md) |
| MCP registry, internal and remote clients, OAuth, tool discovery, dispatch and RisuAccess           | [mcp](docs/structure/mcp.md)                                     |
| Backup UI, restore, upstream conversion, Realm downloads, creator blocking, settings reports        | [backup-sync-hub](docs/structure/backup-sync-hub.md)             |

### Records, synchronization and jobs

| Task                                                                                               | Guide                                                  |
| -------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| Persisted fields, record ownership, settings views and effective characters for pinned chats       | [persistence](docs/structure/persistence.md)           |
| Chat and message fields, chat bindings, version picker and toggles                                 | [chat-metadata](docs/structure/chat-metadata.md)       |
| Boot cache, saves, batches, conflicts, merges, credentials, plugin uninstall, transport            | [resource-sync](docs/structure/resource-sync.md)       |
| Tab feed, incoming records and chats, generation progress, feed locks and restore halt             | [live-updates](docs/structure/live-updates.md)         |
| Tab chat loading, windows, edits, creates, trash, active lists, memos and editor drafts            | [chat-store](docs/structure/chat-store.md)             |
| Job chat windows, patch delivery, streamed chunks, resyncs, callback barriers                      | [job-hydration](docs/structure/job-hydration.md)       |
| Checkpoint dialog, save and load, chat trash, restore, permanent deletion, restore floor           | [chat-checkpoints](docs/structure/chat-checkpoints.md) |
| Draft journal, composer rows, boot recovery and recovery drafts                                    | [draft-recovery](docs/structure/draft-recovery.md)     |
| Tab proxy, `auxFetch`, logs, upgrades, job sockets, recovery, handoff, remote send, host, Web Push | [network-jobs](docs/structure/network-jobs.md)         |
| Request history, timing, failures, push, remote send, reloads, logs, traffic, reports, shares      | [diagnostics](docs/structure/diagnostics.md)           |

### Server, build and repository tools

| Task                                                                                              | Guide                                                          |
| ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Hono, auth, static files, durable writes, proxy, relay, push, health, logging, Docker             | [self-host-server](docs/structure/self-host-server.md)         |
| Resource store, normalization, chat writes, memos, search, trash, checkpoints, card versions      | [server-resources](docs/structure/server-resources.md)         |
| Dated and pre-loss chat captures, scheduling, cleanup, routes, dialog, Storage, history files     | [chat-history](docs/structure/chat-history.md)                 |
| Snapshots, restore, v2 and upstream backup transfers, workers, module, CharX and Realm imports    | [server-backups](docs/structure/server-backups.md)             |
| Jobs, receipts, owner/viewer controls, prompts, reply writes, callbacks, push holds, LLM, tokens  | [server-generation](docs/structure/server-generation.md)       |
| Server live-update socket, hello, frame admission, chat entries and publication budget            | [live-update-feed](docs/structure/live-update-feed.md)         |
| Build, dev, headless host, send probe, `check:docs`, `docs:*`, PWA, upstream checks, CI, releases | [build-test-platforms](docs/structure/build-test-platforms.md) |
| Test wrapper, gate, Vitest, inventory, file budgets, slow tests, mock factories and network guard | [test-harness](docs/structure/test-harness.md)                 |
| Playwright selection, stack, fixtures, two-client checks, browser checks and measurements         | [playwright-harness](docs/structure/playwright-harness.md)     |
| Guide edits, ownership rules, fact ledgers, size limits, audits and issue placement               | [Doc Maintenance](docs/structure/README.md)                    |

For unfinished work, see the [backlog](docs/README.md#backlog). Historical plans and retrieval commands are in the
[archive](docs/archived-plan/README.md).

## Path Ownership

`pnpm docs:owner <path>...` prints the first matching guide in [ownership.json](docs/structure/ownership.json) plus the
other guides and their parts for a shared path. Planned paths work too. Check that a path exists separately. Vitest
files follow their area. Browser harnesses and `e2e/` specs route to
[playwright-harness](docs/structure/playwright-harness.md). `pnpm check:changed` lists the owners of changed paths.

Search-excluded payloads in `.ignore` are `server/assets/token/`, `public/plugin_start.7z`, `src/etc/docs/`, and
`src/ts/rpack/`. For intentional searches of these paths, follow [AGENTS.md](AGENTS.md).

## Glossary

- **CBS** evaluates expressions such as `{{fn::arg}}` through `risuChatParser`. A **lorebook** supplies prompt context
  from entries activated by keys, always-active settings, or `@@` rules.
- A [**prompt preset**](docs/structure/settings-i18n.md#preset-lists) (`botPreset`, `.risup`) holds prompts, parameters,
  and ordered `PromptItem[]`. A **model preset** selects profiles through slots. A **model profile / Connection** holds
  the model ID, key binding, endpoint, and compatibility options. See
  [model slots](docs/structure/llm-requests.md#model-preset-slots) for auxiliary inheritance and fallback requests.
- A **named API key** has metadata in `credentials` and its value in write-only `llmSecrets.credentials`.
- A **module** (`RisuModule`, `.risum`) can supply lore, scripts, assets, and MCP servers. A **persona** holds the
  user's name, icon and prompt, and can embed a module.
- An **inlay** combines `inlays` metadata with an asset, referenced by `{{inlay::id}}`. An **asset** is stored content
  addressed by a logical key such as `assets/<hash>.<ext>`, read and written through asset helpers.
- **Realm / Hub** is the card service reached through the GET-only `/hub-proxy`. **Iris** is the built-in assistant
  using RisuAccess MCP tools.
- A [chat binding](docs/structure/chat-metadata.md#chat-binding) selects the prompt preset, model preset and persona. A
  **character version pin** selects a saved card. An unpinned chat follows the current card (**head**). A
  [chat store pin](docs/structure/chat-store.md#pins-and-eviction) keeps loaded chat data in the tab during work.
- A **generation job** runs on the server. Its **owner** tab answers the job's browser callbacks, such as plugin
  providers, hooks and tools. A [handoff](docs/structure/server-generation.md#generation-channels) moves that role to
  another tab.
- **Detached** server work makes model requests on a channel that refuses every callback. Tasks in the memory task
  service, manual memory command requests on the detached host, and stored-message translation run no plugin hooks. A
  Plugin provider model fails as unregistered. See
  [where plugin hooks apply](docs/structure/plugin-sandbox.md#where-plugin-hooks-apply). A detached copy of data is a
  snapshot, such as the OOC preview's chat copy or an alternative candidate's scope.
- A **resource epoch** identifies the active database. A restore or import that replaces the database invalidates older
  mutation tokens. A **revision** identifies one record's stored version. See
  [epoch rules](docs/structure/server-resources.md#epoch-and-response-rules).
- A **generation receipt** (`server/src/data/generationReceipts.ts`) keeps a job's request id and outcome so a repeated
  send replays the job. A Structured Memory **receipt** is a reply's record line (`MemoryReceiptLine.svelte`).

## Doc Maintenance

See [Doc Maintenance](docs/structure/README.md) for the outline, size limits, fact ledger and issue inbox. Use
[verification passes](docs/structure/README.md#verification-passes) to choose and record the next review.

Last full audit on 2026-12-12 covered this index, Doc Maintenance and all 59 guides at `eada9df93`.
[Audit report](docs/reports/audits/guides/structure-audit-2026-12-12.md).
