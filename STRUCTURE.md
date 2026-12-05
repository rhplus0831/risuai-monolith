# STRUCTURE

RisuAI metatron is a Svelte 5 and TypeScript client. Both the browser app and the PWA use the Hono/Node self-host
server.

## Agent Read Protocol

1. For an edit, read **Repository-Wide Invariants**.
2. For an edit, pick one guide from **Choose By Task** or look up a file with `pnpm docs:owner <path>`. A folder guide
   opens its topic index. For questions, design discussions, and a plan's Current State, use the
   [Answer Protocol](#answer-protocol).
3. Locate terms with `pnpm docs:find <term>`. Read `STRUCTURE.md` and guides over 20,000 bytes by section with
   `pnpm docs:read <guide> [heading...]` or `pnpm docs:read <guide>:<heading>...` across guides. With no heading, the
   outline shows file and section sizes. Start with `Scope` and quote multiword headings. For edits, read relevant
   `Invariants`, `Recipes`, and `Tests`. You may use `Read` or `pnpm docs:read <guide> --all` on guides at most 20,000
   bytes or while editing a guide. Never slice a guide by line range (`sed -n`, `head`, `tail`) or dump a large guide
   with `cat`.
4. Follow `Files` to the source contract and `Coupling` to other affected guides.
5. Confirm identifiers in the current source with `rg -n "<identifier>" <path>`.
6. After source edits, run V1 and the area's focused checks.
7. Update the guide if a named file moves or a contract changes. For guide and ownership edits, run targeted Prettier
   and `pnpm check:docs`. See [Doc Maintenance](docs/structure/README.md).

## Answer Protocol

1. Route again whenever the conversation enters an area you have yet to open in this session. Read at least one relevant
   guide section per area you make a statement about. The one-guide rule applies to edits.
2. Check a behavior where it is consumed. Passing a manifest, hook list, flag, or option only shows what was supplied.
   Read the consumer on the path in question before stating what the value changes.
3. Separate what you read from what you inferred. Put `file:line` only next to the sentence it directly proves. Under a
   **Not verified** heading, list every other assumption the answer relies on and the check that would settle it.
4. When listing paths across areas, verify each entry your recommendation relies on at its consumer, or list it under
   **Not verified**.
5. Verify any **Not verified** item before relying on it for a recommendation, or state explicitly that the
   recommendation is conditional on that item.

## Repository-Wide Invariants

### Tooling

- T1. Use the pnpm `packageManager` pin and Node `engines` range in `package.json`. The server uses Node type stripping.
- T2. Vite and Vitest resolve `src/...` to `/src`. Both the client and strict server compile `shared/`. Use relative
  `.ts` imports, `import type` and erasable TypeScript there. Keep DOM types and runes in the client.
- T3. Use runes in `*.svelte` and `*.svelte.ts`. Preserve boundaries with legacy stores.
- T4. Format with `pnpm format:changed --write` or `pnpm exec prettier --write <files>`. Run `pnpm format:check` before
  committing.
- T5. Describe current behavior and its reason in comments, test titles, identifiers, and file names. Keep plan, phase,
  slice, stop, and audit labels in commits or the [plan archive](docs/archived-plan/README.md).

### Verification

- V1. After the last source edit, run `pnpm check` or `pnpm check:changed` and bare `pnpm --silent test:agent`. After a
  later test-only edit run `pnpm check` and that file. Use focused runs while iterating. Run affected slow tests and
  browser specs, and `pnpm build` for build changes. See [test commands](docs/structure/test-harness.md#recipes).
- V2. Colocate `*.test.ts` files or put them in a sibling `tests/` directory. Vitest uses happy-dom by default. Select
  Node with `@vitest-environment node`. See the [Vitest setup](docs/structure/test-harness.md#vitest-config-and-setup).
- V3. Control clocks and synchronization so gate tests do not depend on elapsed time, CPU speed or scheduling. Tag real
  deadline and performance tests `slow`. Add tests for plausible regressions. See
  [test rules](docs/structure/test-harness.md#test-rules).
- V4. Before committing, `rg` changed product exports and file names across `src`, `server`, `shared`, `public`, `util`,
  `e2e`, and `docs`. Update consumers, source-text readers, and guides.
- V5. Report skipped or blocked checks as unverified.
- V6. Show a new test fails with the guarded line broken. Reproduce a bug with its regression test before fixing it.
- V7. Mock process and I/O boundaries. Share repeated module mocks through
  [typed factories](docs/structure/test-harness.md#mock-factories) in `tests/`. Check defaults against the module's
  exports with `satisfies`.
- V8. Keep imports of test code out of product modules. Put test-only helpers in `tests/`. Run `pnpm check:tests` after
  adding, moving, or tagging a test.
- V9. Tests read product source as text through `node:fs`, not a Vite `?raw` import, which adds the file to the test's
  module graph.

### Data and persistence

- D1. Edit the tab's settings views, character records and chat store, and route chat writes through
  `chatStore.svelte.ts`. Legacy `Database` snapshots are detached. Bind fields through getters/setters or synchronized
  copies. [Pin chats](docs/structure/chat-store.md#pins-and-eviction) before loading and retain the pin, `Chat.id`, and
  `Message.chatId` across awaits. A held chat can be a [window](docs/structure/chat-store.md#selection): `message`
  starts at `chatCoordinates(ref).startIndex`. Call `ensureFullChatLoaded` before reading or replacing the whole
  history.
- D2. Give each persisted field a shared type and owning record. Map settings in `shared/sections.ts` and normalize in
  `server/src/data/normalize/`. Default missing chat and message fields. Sends resolve the
  [chat binding](docs/structure/chat-metadata.md#chat-binding) through `resolveChatBinding`, with no fallback. Write the
  flat model roots (`aiModel`, `subModel`, `seperateModels`) through `writeModelRoot`; see
  [model-root writes](docs/structure/llm-requests.md#compatibility-model-root-writes).
- D3. Preserve persisted spellings, including `seperateModels`, `seperateParameters`, `moduleIntergration`, and
  `PresensePenalty`.
- D4. Resource writes carry revision and epoch. Declare fields that must merge together in the merge groups of
  `src/ts/storage/recordMerge.ts`. Follow the `ChatOp` revision rules in `shared/chats.ts`, preserve optimistic IDs, and
  refuse append collisions. Use `characterStore` for structural writes and validate external mutations. See
  [conflicts](docs/structure/resource-sync.md#conflicts) and [chat store](docs/structure/chat-store.md).
- D5. Keep client/server import parity and shared formats for cards, modules, presets, translator presets, and plugins.
  Preserve persisted discriminators and append to [LLM descriptor codes](docs/structure/llm-requests.md#invariants)
  only. See [card formats](docs/structure/characters-modules.md#card-formats).
- D6. Groups exist only as archived records. Preserve and normalize them, and keep their list, selection, plugin and MCP
  filters, order repair, and the server's refusals of a group owner. See
  [archived groups](docs/structure/characters-modules.md#archived-groups).
- D7. A [trashed chat](docs/structure/server-resources.md#chat-trash) is read-only until restored. Fence job starts and
  writes, omit trash from active lists and search, and use Chat Trash for deletion and retention.

### Platform and network

- P1. The self-host server and Vite dev inject `globalThis.__NODE__`. Keep `isNodeServer` guarding the boot import in
  `src/main.ts`. See [boot](docs/structure/app-shell.md#boot).
- P2. Generation jobs run on the server and plugin providers in the owner's tab. Tab requests other than Plugin and
  WebLLM go through the server. The tab writes `llmSecrets` and `secrets` credentials and reads only their masked
  status. Use `auxFetch` for stored credentials and `globalFetch`/`fetchNative` otherwise. See
  [request flows](docs/structure/llm-requests.md#flows), [credentials](docs/structure/llm-credentials.md#invariants) and
  [transport](docs/structure/network-jobs.md#invariants).

### Security

- S1. Sanitize untrusted HTML before `{@html}`. `ParseMarkdown` sanitizes normal output. After `notrim` or later HTML
  transforms, apply `trimMarkdown` or `trimMarkdownSharingStyles` to the final chat HTML. Respect safe boot's `css`
  switch for custom CSS and GUI HTML. See [sanitizing](docs/structure/cbs-rendering/display.md#invariants) and
  [safe boot](docs/structure/app-shell.md#safe-boot).
- S2. Preserve character, module, and trigger `lowLevelAccess` checks on server Lua network/LLM calls and low-level
  trigger effects. See [scripts and triggers](docs/structure/scripts-triggers.md#invariants).
- S3. `scopeCss` drops unapproved CSS `@import` hosts. A component that renders chat CSS re-renders when
  `cssImportPolicyVersion` changes. See [CSS imports](docs/structure/cbs-rendering/display.md#shared-styles).
- S4. Client traces of prompts, replies, files or request bodies go through `debugLog`
  (`src/ts/diagnostics/debugLog.ts`), not `console.log`; never print a credential. Server per-request and chat-text
  lines use `console.debug`. See [debug output](docs/structure/diagnostics.md#invariants).

### UI

- U1. Use [theme tokens](docs/structure/ui-theming.md#theme) in `src/styles.css` for backgrounds, text, and borders.
  They support opacity modifiers.
- U2. Add user-visible strings to `src/lang/en.ts` and import `{ language }` from `src/lang`. Follow
  [UX copy and glossary](docs/ux-copy.md); see [languages](docs/structure/settings-i18n.md#languages).
- U3. Use `src/ts/alert.ts` helpers for errors and confirmations.
- U4. Screen actions change stores. The router applies URLs and mirrors settled state into history. Resolve characters
  by `selection.characterId` or `selectedCharacter()` and carry stable IDs across awaits. Switch with
  `selectCharacter(chaId)`, where `null` is home. See [URL routes](docs/structure/app-shell.md#url-routes).

### Release

- R1. When the [upstream compatibility release](docs/backlog/upstream-ledger.md) advances, update `version.json`
  `version` and `appVer` in `src/ts/storage/database.svelte.ts` together. See
  [release identifiers](docs/structure/build-test-platforms.md#state). Only the owner raises `version.json` `metatron`.

## Choose By Task

### Chat, models and memory

| Task                                                                                                                                                                                                 | Guide                                                           |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| Send, prompt previews and context reports, lore activation/stops, Draft/BTW hooks, slash commands, rerolls, search and inlays                                                                        | [chat-pipeline](docs/structure/chat-pipeline.md)                |
| OOC questions beside the chat: segments, answer paths, partial answers, pruning, panel actions, toggle settings and `/api/ooc/answer`                                                                | [ooc-session](docs/structure/ooc-session.md)                    |
| Models, profiles, slots, providers, request interception, retries, streaming, response checks and standalone requests                                                                                | [llm-requests](docs/structure/llm-requests.md)                  |
| Named API keys and the API Keys tab, credential slots and bindings, write-only credential leaves, auxiliary `/proxy2` operations, output redaction                                                   | [llm-credentials](docs/structure/llm-credentials.md)            |
| Token counts, tokenizer choice, token-count cache and workers, tokenizer playground                                                                                                                  | [tokenizers](docs/structure/tokenizers.md)                      |
| Per-chat memory, trim confirmation, SupaMemory, HypaV2/V3, Hanurai and background memory tasks                                                                                                       | [memory](docs/structure/memory.md)                              |
| Embedding processors, vector cache, embedding credentials, local Transformers.js models and the embedding playground                                                                                 | [embeddings](docs/structure/embeddings.md)                      |
| Structured Memory store, records, projection, writer, Timeline chapters, Threads and quiet-turn reminders, prompt lanes, receipts and health, panel, lifecycle, rebuild, page tools and page updates | [structured-memory](docs/structure/structured-memory/README.md) |
| CBS, Markdown, sanitizing, variables, partial edit, code-fence highlighting, display transforms and the server transform service                                                                     | [cbs-rendering](docs/structure/cbs-rendering/README.md)         |
| Translation providers, translator presets, stored translations and bilingual display                                                                                                                 | [translation](docs/structure/translation.md)                    |
| TTS, image generation, media compression, auxiliary model selector and media playgrounds                                                                                                             | [media-aux](docs/structure/media-aux.md)                        |

### Client, content and extensions

| Task                                                                                                                                                                                                | Guide                                                            |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Boot, safe boot, window errors, navigation, URL/history, screen stores, flags and hotkeys, home screen and version line                                                                             | [app-shell](docs/structure/app-shell.md)                         |
| Chat screen layout, composers and their Stop, busy and send-key controls, context meter, message jumps and chat navigation, screenshot export                                                       | [chat-screen](docs/structure/chat-screen.md)                     |
| Sidebar, chat branches, memo panel, progress window, character catalog sort and favorites, recent chats, folder fold, GUI primitives, popups and theme                                              | [ui-theming](docs/structure/ui-theming.md)                       |
| Transcript rows, mount hold, reader lock, scroll anchors, message row, message editors, selection and memo actions                                                                                  | [chat-transcript](docs/structure/chat-transcript.md)             |
| Settings registry, navigation and search, preset pickers, prompt, input hook and request-rule editors, i18n                                                                                         | [settings-i18n](docs/structure/settings-i18n.md)                 |
| Character cards and trash, archived groups, chat-file import/export, module and persona catalogs, folders, card/module import waits                                                                 | [characters-modules](docs/structure/characters-modules.md)       |
| Lorebook editor tabs, lore lists and filter, bulk lore actions, chat lore overrides UI                                                                                                              | [lorebook-editor](docs/structure/lorebook-editor.md)             |
| Asset URLs, thumbnails, Storage cleanup client and previews, signed fetches, asset client, queues and batch codec, the server's asset route, verification, thumbnail cache and asset mark and sweep | [assets](docs/structure/assets.md)                               |
| globalApi facade, file writers, chat fold, utilities, alerts, toasts, reload and terminal notices and Iris                                                                                          | [global-api](docs/structure/global-api.md)                       |
| Regex, trigger v2, Lua editors, script engines and server command effects                                                                                                                           | [scripts-triggers](docs/structure/scripts-triggers.md)           |
| Plugin v3 install and uninstall, sandbox, host API, hooks, providers, permissions and reload                                                                                                        | [plugin-sandbox](docs/structure/plugin-sandbox.md)               |
| Plugin storage: `pluginStorage`, `getLocalPluginStorage()` and `safeLocalStorage`, write expectations                                                                                               | [plugin-storage](docs/structure/plugin-storage.md)               |
| Plugin database, character and chat getters and setters, detached chat reads, archived-group filtering and chat-list reconciliation                                                                 | [plugin-data-access](docs/structure/plugin-data-access.md)       |
| Plugin chat instances: per-chat sandboxes, job hook bindings, instance-local storage keys                                                                                                           | [plugin-chat-instances](docs/structure/plugin-chat-instances.md) |
| MCP client registry, internal and remote clients, OAuth, tool discovery and dispatch, RisuAccess                                                                                                    | [mcp](docs/structure/mcp.md)                                     |
| Backup UI and restore selection, upstream format conversion (`server/src/data/upstream/`), Realm download and cancel, creator blocking and settings reports                                         | [backup-sync-hub](docs/structure/backup-sync-hub.md)             |

### Records, synchronization and jobs

| Task                                                                                                                                                                                                                  | Guide                                                  |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| Persisted fields, records, settings views and field ownership                                                                                                                                                         | [persistence](docs/structure/persistence.md)           |
| Stored chat fields, chat bindings, chat toggles and message fields                                                                                                                                                    | [chat-metadata](docs/structure/chat-metadata.md)       |
| Boot cache, save entry points and loop, batches, conflicts, merges, credential writes, tab side of plugin uninstall and transport                                                                                     | [resource-sync](docs/structure/resource-sync.md)       |
| Tab feed connection, incoming records and chats, generation progress, feed locks and restore halt                                                                                                                     | [live-updates](docs/structure/live-updates.md)         |
| Tab chat writes, chat loading and windows, chat creates and deletes, the trash mark and active lists, memos, editor drafts across remounts, job hydration                                                             | [chat-store](docs/structure/chat-store.md)             |
| Chat checkpoints (save, list, load) and their dialog, chat trash requests (trash, restore, permanent delete), restore floor on the client                                                                             | [chat-checkpoints](docs/structure/chat-checkpoints.md) |
| Draft journal, composer rows, boot recovery and recovery drafts                                                                                                                                                       | [draft-recovery](docs/structure/draft-recovery.md)     |
| Tab fetch and proxy, keyed auxiliary requests (`auxFetch`), upgrade notice, this tab's request log and its redaction, generation socket, follow and recovery, device handoff, remote send and host commands, Web Push | [network-jobs](docs/structure/network-jobs.md)         |
| Durable request history, job stage timing, checked failures, push, remote send and reload diagnostics, opt-in browser log and traffic meter, reports and support shares                                               | [diagnostics](docs/structure/diagnostics.md)           |

### Server, build and repository tools

| Task                                                                                                                                                                           | Guide                                                          |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------- |
| Hono process and routes, auth, static serving, storage routes, durable file writes, proxy, remote command relay, push, storage health scan, log level, Docker and deploy files | [self-host-server](docs/structure/self-host-server.md)         |
| Server resource store, normalization, server chat writes, chat tables and stored memos, message search, chat and character trash and checkpoints                               | [server-resources](docs/structure/server-resources.md)         |
| Chat history: dated captures of each chat, the timed pass and cleanup, captures before a loss, routes, capture dialog, Storage panel and history file                          | [chat-history](docs/structure/chat-history.md)                 |
| Server snapshots, restore, version-2 backups, upstream backup transfers and workers, module, CharX and Realm imports                                                           | [server-backups](docs/structure/server-backups.md)             |
| Generation jobs, receipts and owner/viewer controls, prompt assembly, reply persistence, plugin callbacks, completion push holds, LLM and token routes                         | [server-generation](docs/structure/server-generation.md)       |
| Server live-update socket, hello, frame admission, chat entries and publication budget                                                                                         | [live-update-feed](docs/structure/live-update-feed.md)         |
| Build and dev runners, headless host CLI, send timing probe, docs scripts (`check:docs`, `docs:*`), worker/PWA, upstream checks, CI and releases                               | [build-test-platforms](docs/structure/build-test-platforms.md) |
| Test wrapper and one-sided gate, Vitest config, test inventory and file-size budgets, slow tests, mock factories, network guard                                                | [test-harness](docs/structure/test-harness.md)                 |
| Playwright spec selection, browser stack and fixtures, two-client checks, browser check and measurement scripts                                                                | [playwright-harness](docs/structure/playwright-harness.md)     |
| Guide edit rules, path ownership rules, fact ledgers, size limits and issue placement                                                                                          | [Doc Maintenance](docs/structure/README.md)                    |

For unfinished work, see [active plans](docs/plan/README.md). Completed plans and retrieval commands are in the
[archive](docs/archived-plan/README.md).

## Path Ownership

`pnpm docs:owner <path>...` prints the first matching guide in `docs/structure/ownership.json`. For shared files it also
names the other guides and their parts. It accepts planned paths. Vitest files route to the area they exercise; `e2e/`
specs and browser harnesses route to playwright-harness. `pnpm check:changed` reports the owners of changed paths.

Search-excluded payloads in `.ignore` are `server/assets/token/`, `public/plugin_start.7z`, `src/etc/docs/`, and
`src/ts/rpack/`. For intentional searches of these paths, follow [AGENTS.md](AGENTS.md).

## Glossary

- **CBS** evaluates expressions such as `{{fn::arg}}` through `risuChatParser`. A **lorebook** supplies prompt context
  from entries activated by keys, always-active settings, or `@@` rules.
- A **prompt preset** (`botPreset`, `.risup`) holds prompts, parameters, and ordered `PromptItem[]`. A **model preset**
  selects profiles through slots. A **model profile / Connection** holds the model ID, key binding, endpoint, and
  compatibility options. Unset **aux model** slots fall back to the sub slot.
- A **named API key** has metadata in `credentials` and its value in write-only `llmSecrets.credentials`.
- A **module** (`RisuModule`, `.risum`) can supply lore, scripts, assets, and MCP servers. A **persona** holds the
  user's name, icon and prompt, and can embed a module.
- An **inlay** combines `inlays` metadata with an asset, referenced by `{{inlay::id}}`. An **asset** is stored content
  addressed by a logical key such as `assets/<hash>.<ext>`, read and written through asset helpers.
- **Realm / Hub** is the card service reached through the GET-only `/hub-proxy`. **Iris** is the built-in assistant
  using RisuAccess MCP tools.
- A **chat binding** is the chat's saved prompt preset, model preset and persona selection. See
  [chat binding](docs/structure/chat-metadata.md#chat-binding).
- A **generation job** runs on the server. Its **owner** tab answers the job's browser callbacks, such as plugin
  providers, hooks and tools, and a **handoff** moves that role to another tab. See
  [generation channels](docs/structure/server-generation.md#generation-channels).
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

For the guide outline, size limits, fact-ledger checks, and issue inbox, see
[Doc Maintenance](docs/structure/README.md).

Last full audit on 2026-12-05 covered this index, Doc Maintenance and all 58 guides at `43c64555c`.
[Audit report](docs/reports/audits/guides/structure-audit-2026-12-05.md).
