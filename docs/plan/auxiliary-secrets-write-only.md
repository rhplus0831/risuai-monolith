# Auxiliary Secrets Write-Only (2026-12-02)

Status: every slice landed: 1 (3f8fac17d), 2 (7694016f9), 3 (78bffef43), 4 (c1e3fa023), 5 (e0dbcfb15).
Audited before its run: [report](../reports/audits/plan-runner/auxiliary-secrets-write-only-2026-12-02.md) (no
P1 open; A4 is a Limitation and A7 narrowed D10).

Sources: the owner's report that "API 키 가리기" (Hide API Keys) protects almost nothing while LLM keys are
write-only, which leads users to assume every key is held by the server; the write-only `llmSecrets` design
(`f0da89631`, [API Keys](../structure/llm-requests.md#credentials),
[credential writes](../structure/resource-sync.md), [credential routes](../structure/server-resources.md));
[auxiliary credentials](../structure/network-jobs.md#auxiliary-credentials); and a read of the call sites
listed under each slice (2026-12-02, `dev` at `ee0859ad0`).

## Goal

Every API key the app stores is write-only, as LLM keys are today. The tab never holds a stored key in plaintext.
It can see whether a key is set and its last characters, replace it, and clear it. Requests that need a stored key
go through the server, which adds the key. Then the Hide API Keys checkbox has nothing left to hide, so it is
removed from the screen and its field is kept only so old data still loads.

Today the `secrets` section ([`shared/sections.ts`](../../shared/sections.ts) `SECTION_FIELDS.secrets`) and the
character `oaiTTSConfig.apiKey` are ordinary readable fields. The tab builds the provider request with the key
itself (`src/ts/process/tts.ts`, `src/ts/process/stableDiff.ts`, `src/ts/translator/translator.ts`,
`src/ts/process/memory/hypamemory.ts`, `src/ts/process/memory/contextualEmbedding.ts`,
`src/ts/process/mcp/googlesearchclient.ts`). Most of their input fields show the key as plain text. Only four
follow `settings.ui.hideApiKey`.

## Workflow

Slice sizes map to workflows as in today's plans: _small_ → `opus-lite`, _hard_ → `opus-workflow`.

## Decisions

Defaults below apply unless the owner overrides them before the run starts.

- **D1. `secrets` becomes a second write-only kind; its values are not moved into `llmSecrets`.** The server gives
  the `secrets` kind a masked `project` and a `prepareWrite` guard, as `server/src/data/kinds.ts` does for
  `llmSecrets`. The write-only machinery is driven by one shared table of write-only kinds and their credential
  leaves, instead of `kind === "llmSecrets"` branches (`server/src/data/kinds.ts`, `server/src/routes/resources.ts`,
  `src/ts/storage/recordMerge.ts`, `src/ts/storage/resourceSync.svelte.ts`, `src/ts/storage/records.svelte.ts`,
  `src/ts/storage/llmSecrets.svelte.ts`, `src/ts/bootstrap.ts`). Reason: stored values stay in their record, so no
  value has to move between two resources, which would risk losing data. The readable fields next to the keys
  (URLs, models, LoRAs) keep their `settings.secrets.<field>` bindings. The masking machinery already keeps
  readable siblings next to credential leaves (`withStoredSecrets` in `shared/llmSecrets.ts`). Rejected
  alternative: moving only the credential leaves into `llmSecrets` and leaving the readable fields in `secrets`.
  That needs a startup migration across two resources, and a join of the two records wherever a URL meets its key
  (the stored-target rows, server embeddings, the compatible export).
- **D2. The credential leaves of `secrets`.** Single fields: `NAIApiKey`, `elevenLabKey`, `voyageApiKey`,
  `huggingfaceKey`, `fishSpeechKey`, `stabilityKey`, `falToken`. One leaf inside each of these objects:
  `deeplOptions.key`, `deeplXOptions.token`, `hypaCustomSettings.key`, `openaiCompatImage.key`, `wavespeedImage.key`,
  `googleSearchCredentials.apiKey`. Every other field of these objects stays readable: `freeApi`, `url`, `model`,
  `size`, `quality`, `loras`, `reference_*`, `searchEngineId`. The leaf table, the path codec and `MaskedLeaf`
  (hint rules) are shared with `llmSecrets` in `shared/llmSecrets.ts`. Rename that module only if the slice finds
  the name misleading.
- **D3. A request that needs a stored key goes through `/proxy2` auxiliary operations; a request with no stored key
  keeps its current transport.** The tab checks whether the key is set from its masked status, never from a value.
  Keyless requests (local DeepLX without a token, a custom embedding server with no key, keyless OpenAI-compatible
  image endpoints) keep the browser's `globalFetch` path and its local-network behavior. A request with a key is
  sent from the server, so `localhost` in its URL means the server host
  ([LLM invariant](../structure/llm-requests.md#invariants)).
- **D4. Rows with a fixed host extend `AUX_OPS`** (`server/src/llm/auxOps.ts`). How the key is added becomes data:
  a header name and a prefix, or the query `key`. That covers `Authorization: Bearer`, `x-api-key`, `xi-api-key`,
  `Authorization: DeepL-Auth-Key`, `Authorization: Key` (fal.ai), and Google's `key` query parameter. The
  `secrets` argument of `planAuxOp` becomes the stored `llmSecrets` and `secrets` records together
  (`server/src/app.ts`, where it is read today). The existing redaction, the refusal of redirects, and the check
  that refuses a JSON answer carrying the key (a 502 for a successful answer, the upstream status with a
  replacement body for an error) apply to the new rows unchanged.
- **D5. Rows for URLs the user configured read the URL from the stored records.** These rows send the key only to
  the endpoint that the row's resolver builds from the stored URL. They never send it to a URL the caller
  supplies. A request whose URL differs from that endpoint is refused with 400. Each resolver keeps the URL
  building the tab caller does today, and the server row and the tab caller share it:
  `memoryTranslateMedia.NAIImgUrl` (NovelAI image) and `secrets.openaiCompatImage.url` are complete endpoints, used
  as stored; `secrets.hypaCustomSettings.url` keeps an existing `/embeddings` and otherwise gets it appended after
  a trailing slash is trimmed (`appendLastPath`, as `hypamemory.ts` and `server/src/prompt/embeddings.ts` do);
  `secrets.deeplXOptions.url` loses a trailing slash and gets `/translate` only when it does not end with it
  (`translator.ts`); and, in slice 4, the character's `oaiTTSConfig.baseURL` is trimmed, falls back to the
  official URL, loses trailing slashes and gets `/audio/speech` (`tts.ts`). A stored URL may use `http:` (a local
  DeepLX, for one), because the owner configured it. This is the same trust as a custom model URL with a named
  credential (`server/src/llm/request.ts`). URL userinfo is still refused.
- **D6. WaveSpeed.** The model list, the submit, and the `/predictions/{id}/result` poll become rows on
  `https://api.wavespeed.ai`. The final download of `outputs[0]` stays in the tab and is sent without the key.
  Before relying on this, the slice checks the provider's documentation (or a recorded response) that output URLs
  need no key. If they do need one, it stops with `QUESTION`.
- **D7. The character TTS key becomes a named credential.** `oaiTTSConfig.apiKey` is replaced by
  `oaiTTSConfig.credentialId`. That id names an entry in the `credentials` collection, whose value lives in
  `llmSecrets.credentials.<id>.key`. The API Keys tab already manages these, so per-character keys are not given
  their own write-only path. The credential is type `openai` when the character's base URL is the official
  `https://api.openai.com/v1`, and `custom` otherwise. `credentialsUsing` (the delete confirmation) lists the
  characters that name a credential. A one-time startup migration converts stored keys. The new id is derived
  from the character id, so running the migration again finds the entry it already wrote. The migration runs in
  the startup transaction **before** the normalization pass (`normalizeRecords` in
  `server/src/data/resourceStore.ts`), because the normalizer will drop `apiKey`.
- **D8. Backups.** Full and partial native archives clear the `secrets` credential leaves in the staged copy
  before `VACUUM INTO` (`server/src/data/exportScrub/worker.ts`). They keep the readable fields, such as the
  DeepLX URL and WaveSpeed LoRAs. Character keys leave with `llmSecrets`, now that they are named credentials.
  After a restore the user enters these keys again, as for LLM keys today. The RisuAI-compatible export keeps its
  `includeSecrets` behavior: the server still reads stored `secrets`, and it rebuilds `oaiTTSConfig.apiKey` from
  the named credential when keys are included. Its import turns an incoming `oaiTTSConfig.apiKey` into a named
  credential, with a new report code `character-tts-key-to-credential` (`shared/upstreamBackup.ts`). Server
  snapshots keep everything.
- **D9. Hide API Keys.** The `display.hideApiKey` item is removed from `src/ts/setting/advancedSettingsData.ts`
  and its section list. `hideApiKey` stays in `shared/database.ts`, `SECTION_FIELDS.ui` and
  `server/src/data/normalize/ui.ts`, so stored records and upstream backups still load. Nothing reads it, and a
  comment at the type says it is kept for data compatibility. The `hideApiKeys` language keys are removed. A
  credential input is always a `SecretInput`, which is always masked.
- **D10. External writes.** A write that carries a `secrets` credential leaf is refused, the way
  `collectionStore.svelte.ts` refuses `llmSecretKeys` today. This covers the external setting-section writes
  (`SETTING_SECTIONS`). Plugin `setDatabase` cannot write these fields today and needs no new check: its
  `allowedDbKeys` list (`src/ts/plugins/plugins.svelte.ts`) leaves them out, and other names go to plugin storage
  (`setPluginCustomValue`), which D11 leaves out of this plan; the slice keeps credential names out of that list.
  After slice 4, plugin `getChar` / `getCharacter` return no key, because characters no longer hold one. An
  incoming `oaiTTSConfig.apiKey` on a plugin `setChar` is dropped by the shared character normalizer, in the tab
  and on the server.
- **D11. Out of this plan** (recorded to [deferred work](../backlog/deferred-work.md) when the plan is archived):
  MCP OAuth refresh tokens and client secrets (`authRefreshes`, whose OAuth flow runs in the tab:
  `src/ts/process/mcp/mcplib.ts`); plugin argument values and plugin storage, which hold arbitrary strings; and
  credentials typed into `additionalParams` or `customModels.params` header lines.

## Limitations

- **A keyed service the browser can reach but the server cannot stops working.** From slice 2 (slice 4 for a
  character's own TTS key), a request with a stored key is sent by the server (D3), so its URL is resolved from the
  server's network, not the browser's. This affects a keyed DeepLX, custom embedding, OpenAI-compatible image, or
  character OpenAI TTS endpoint at a loopback address (`localhost`, `127.0.0.1`, `0.0.0.0`) or any other address
  only the browser's machine reaches, when the server runs on another machine or in a container (a Docker install:
  inside the container `localhost` is the container, [LLM invariant](../structure/llm-requests.md#invariants)). A
  keyless endpoint keeps the browser path. The provider error shows; no stored key is lost. The user recovers by
  pointing the URL at an address the server can reach (for Docker, the host's address), or by running the service
  where the server can reach it; a service that listens only on loopback may also need its listening address
  changed. Keeping the browser path for these would need the tab to hold the key, which is what this plan
  removes.

## Checks

Each slice runs V1 (`pnpm check`, bare `pnpm --silent test:agent`), its focused tests, and
`pnpm --silent test:agent --e2e --e2e-since=<gate>`. It also runs `pnpm check:docs` and `pnpm format:check`
after guide edits. A slice that adds or moves a test runs `pnpm check:tests`. The run's full checks are
`pnpm --silent test:agent --all` and the run-wide e2e.

## Slices

### 1. Server auxiliary operations for the remaining providers (_hard_)

Depends on nothing. Server only: no tab caller changes.

- Files: `server/src/llm/auxOps.ts`, `server/src/routes/proxy.ts`, `server/src/app.ts` (the `secrets` argument
  and the stored-target lookup), `server/src/llm/redact.ts` (the plan's secrets for response redaction),
  `server/src/tests/auxOps.test.ts`, `server/src/tests/llmRoutes.test.ts`.
- Design:
  - Injection as data (D4), with the three existing injection forms (bearer, query `key`, `x-api-key`) unchanged
    and extended to the placements D4 lists. The list of caller credential headers that are stripped gains
    `xi-api-key`.
  - Fixed-host rows (method, origin, path pattern, allowed query parameters):
    - ElevenLabs: synthesis `POST /v1/text-to-speech/{voiceId}`, and the voice list `GET /v1/voices` (the tab
      already sends it as `GET`).
    - NovelAI TTS: `GET https://api.novelai.net/ai/generate-voice` with its query parameters `text`, `voice`,
      `seed`, `opus`, `version` (`tts.ts` `case "novelai"`).
    - Hugging Face: `POST https://api-inference.huggingface.co/models/{model}`. The model segment may contain one
      `/`.
    - Fish Speech: `POST https://api.fish.audio/v1/tts`, and the model list `GET /model` with `self`.
    - Stability: `POST https://api.stability.ai/v2beta/stable-image/generate/(core|ultra|sd3)`, multipart.
    - fal.ai: `POST https://fal.run/{model path}`.
    - WaveSpeed (D6): `GET /api/v3/models`, `POST /api/v3/{model path}`, `GET /api/v3/predictions/{id}/result`.
    - Voyage: `POST https://api.voyageai.com/v1/embeddings` and `/v1/contextualizedembeddings`.
    - DeepL: `POST /v2/translate` on `https://api.deepl.com` and on `https://api-free.deepl.com`.
    - Google Custom Search: `GET https://customsearch.googleapis.com/customsearch/v1` with its query list from
      `googlesearchclient.ts`, and the key in the `key` query parameter.
  - Stored-target rows (D5): `novelai-image`, `openai-compat-image`, `custom-embeddings`, `deeplx-translate`. The
    target is resolved from the stored records when the request arrives, with the row's resolver (D5), in a module
    the tab callers of slice 2 import too. An empty stored URL or an empty key refuses, and so does a request URL
    other than the resolved endpoint.
  - The binary answers (audio, images, the NovelAI zip) stream through as the existing non-JSON path does.
    JSON answers keep the check that refuses a response carrying the key. The existing body limit of
    `/proxy2` covers Stability multipart and base64 reference images. Note the largest expected body in the
    row's comment.
- Tests: one sentinel key per row, which must be injected and must not echo back. Each resolver with a full
  endpoint, a base URL, and a trailing slash. The caller's own credential
  headers and `key` parameter must be stripped. Requests are refused for a wrong origin, method or path, an extra
  query parameter, a different stored target, `localhost` on a fixed-host row, and an empty key. Multipart bytes
  must arrive byte-for-byte for Stability. Each new row needs a V6 failure, shown with its injection or target
  check broken.
- Guides: [network-jobs](../structure/network-jobs.md) auxiliary credentials;
  [llm-requests](../structure/llm-requests.md) `AUX_OPS` file entry and Limitations (stored-target rows).

### 2. Tab callers send keyed requests through the server (_hard_)

Depends on 1. Each caller below keeps its keyless path (D3). The tab still holds the keys until slice 3, so this
slice can land and be used on its own, with the one change in Limitations.

- Files: `src/ts/process/tts.ts` (ElevenLabs, NovelAI, Hugging Face, Fish Speech, the ElevenLabs voice list),
  `src/lib/SideBars/CharConfig.svelte` (the Fish Speech model list only), `src/ts/process/stableDiff.ts` (NovelAI,
  Stability, fal.ai, OpenAI-compatible, WaveSpeed), `src/lib/Setting/Pages/ImageGenerationSettings.svelte` (the
  WaveSpeed model list only), `src/ts/translator/translator.ts` (DeepL, DeepLX),
  `src/ts/process/memory/hypamemory.ts`, `src/ts/process/memory/contextualEmbedding.ts`,
  `src/ts/process/mcp/googlesearchclient.ts`, `src/ts/network/auxFetch.ts`, and a new tab helper that says
  whether a `secrets` credential is set.
- Design:
  - Add one helper, `auxSecretSet(path)`. Until slice 3 it reads the plaintext field; slice 3 re-implements it
    from the masked status. Every caller decides keyed or keyless through this helper only, and none reads a
    `settings.secrets.<key>` value.
  - A keyed request calls `auxFetch` / `auxFetchJson` with the slice 1 row, without the key in headers or URL. A
    stored-target request sends the URL built by the row's resolver (D5) from the settings. A stale tab URL is
    refused by the server, and that refusal shows as the provider error.
  - Before a row that reads a stored key, URL or binding (every row this plan adds), `auxFetch` waits for the
    resource writes, `waitForResourceFlush(flushResources(), signal)`, which it does today only with a
    `profileId`, and then for credential writes as today. So a key, URL or character binding saved just before
    the request is the one the server uses, including the key Google Search's first-use prompt saves.
  - The OpenAI TTS branches are left alone. Slice 4 owns the character key.
  - The `src/ts/process/memory/tests/hypamemoryv2.ts` oracle copy mirrors the client request shape. Update it
    only if its tests read the changed branches.
- Tests: each caller test checks that the keyed branch calls `auxFetch` with the right row and sends no key, and
  that the keyless branch keeps `globalFetch` (D3). A request sent right after a settings change, with no
  credential write queued, waits for that save. Use the existing module mocks: `src/ts/process/ttsOpenAI.test.ts`
  shows the pattern. Show the V6 failure with the key put back in the headers.
- Guides: [media-aux](../structure/media-aux.md), [translation](../structure/translation.md),
  [memory](../structure/memory.md) embedding providers; the "Bind auxiliary credentials through
  `settings.secrets.<field>`" line in [settings-i18n](../structure/settings-i18n.md) stays until slice 3.

### 3. Write-only `secrets` section (_hard_)

Depends on 2: after this slice the tab holds no `secrets` leaf value (the character TTS key goes in slice 4).

- Files: `shared/llmSecrets.ts` (the table of write-only kinds and leaves from D1 and D2, the path codec, and the
  mask), `shared/resources.ts` (boot cache reasons), `shared/jobs.ts` (`HIDDEN_HYDRATION_KINDS`, or a masked
  hydration of `secrets`), `server/src/data/kinds.ts`, `server/src/routes/llmSecrets.ts` (the routes become
  parameterized by kind; `/api/llm-secrets/*` keeps its spelling and a sibling family is added for `secrets`),
  `server/src/routes/resources.ts`, `server/src/routes/resourceBoot.ts`, `server/src/data/exportScrub/worker.ts`
  (D8), `server/src/data/databaseProjection.ts` (the tab-facing mirror blanks `secrets` leaves; jobs keep the
  stored values), `server/src/llm/settings.ts` and `server/src/llm/redact.ts` (`collectSecrets` and the
  support-share redactor in `server/src/diagnostics/share.ts` learn the `secrets` leaves),
  `src/ts/storage/llmSecrets.svelte.ts` (queue and status keyed by kind), `src/ts/storage/resourceClient.ts` (the
  credential write transport: its route and conflict identity by kind), `src/ts/storage/resourceSync.svelte.ts`,
  `src/ts/storage/recordMerge.ts`, `src/ts/storage/records.svelte.ts`, `src/ts/bootstrap.ts`,
  `src/ts/storage/collectionStore.svelte.ts` (D10), `src/ts/storage/browserLocalImport.ts` (its legacy Google
  credentials import queues the key as a credential write and keeps the search engine id readable),
  `src/ts/storage/settingsViews.svelte.ts` (header comment), `src/lib/UI/GUI/SecretInput.svelte`,
  `src/ts/setting/types.ts`, `src/ts/setting/settingRegistry.ts`, `src/lib/Setting/SettingRenderer.svelte` and
  `src/lib/Setting/Wrappers/` (a settings item type that renders a `SecretInput` for the data-driven translation
  keys), `src/ts/setting/translationSettingsData.ts`,
  `src/ts/setting/credentialLinks.ts` (`NAIApiKey` becomes a `path`), the settings pages
  `src/lib/Setting/Pages/{VoiceSettings,ImageGenerationSettings,MemorySettings}.svelte`,
  `src/lib/Playground/PlaygroundEmbedding.svelte`, `src/ts/process/mcp/googlesearchclient.ts` (its first-use
  prompt stores the key through the secret queue and checks whether it is set from the mask), the helper from slice 2, `src/lang/en.ts` and the other language
  files for any new strings.
- Design:
  - Server reads, `PUT` responses, the boot response, and job hydration all answer `secrets` masked. A plain write
    that carries a leaf is refused, and a write to a readable field keeps the stored keys. The change feed sends
    no patch body for the kind: kinds with a `project` already behave this way
    (`server/src/data/resourceStore.ts`).
  - The tab's mirror holds `""` for every leaf and the masked status beside it. The save cycle sends queued
    `secrets` writes after its resource batches with the `secrets` revision, as `llmSecrets` writes are sent today.
  - Every credential input on the pages above becomes `<SecretInput path=…>`. This removes the three
    `hideText={settings.ui.hideApiKey}` reads in `ImageGenerationSettings.svelte` and `MemorySettings.svelte`.
  - Existing stored rows need no migration: the values stay where they are (D1).
- Tests: `server/src/tests/llmSecrets.test.ts`-style route tests for the `secrets` kind (set, clear, a stale
  revision, epoch, a masked answer); refusal of resource writes that carry a leaf, and kept keys after a write to a
  readable field; a masked boot read, a masked read-ref, and masked job hydration; the native archive scrub with
  readable fields kept (D8); value-based redaction of a `secrets` sentinel in request history and support shares;
  the client queue across both kinds; `SecretInput` and the translation settings item. Update the tests that pin
  plaintext today: `src/ts/storage/tests/snapshots.test.ts` and the `NAIApiKey` writes in `server/src/tests/resourceKinds.test.ts`.
- Guides: [resource-sync](../structure/resource-sync.md) credential writes and boot cache;
  [server-resources](../structure/server-resources.md) credential routes;
  [backup-sync-hub](../structure/backup-sync-hub.md) Invariants and
  [server-backups](../structure/server-backups.md) archive export (native archives no longer carry auxiliary
  service keys); [settings-i18n](../structure/settings-i18n.md) (replace the `settings.secrets.<field>` line);
  [persistence](../structure/persistence.md) field ownership; STRUCTURE P2 wording if it names only `llmSecrets`.

### 4. Character TTS key becomes a named credential (_hard_)

Depends on 3. It shares `server/src/app.ts` and `server/src/llm/auxOps.ts` with slice 1.

- Files: `shared/database.ts` (`oaiTTSConfig.credentialId`; `apiKey` removed from the type and kept only where
  the importer and the migration read old data), `shared/characters.ts`, `server/src/data/normalize/characters.ts`,
  `shared/llm/credentialSlots.ts` (which credential types a character TTS binding accepts: `openai`, `custom`),
  `server/src/data/resourceStore.ts` or a new migration module that it calls before `normalizeRecords` (D7),
  `server/src/llm/auxOps.ts` and `server/src/app.ts` (an `openai-tts-character` stored-target row, which takes the
  character id, the stored `baseURL` and the bound credential), `src/ts/process/tts.ts` (OpenAI TTS branches),
  `src/lib/SideBars/CharConfig.svelte` (a credential select in place of the key input, which removes the last
  `hideApiKey` read), `src/ts/model/credentials.ts` (`credentialsUsing` counts characters),
  `server/src/data/upstream/importCharacters.ts`, `server/src/data/upstream/importDatabase.ts` (it owns the
  credential registry and emits `llmSecrets` before it converts characters),
  `server/src/data/upstream/exportDatabase.ts`, `shared/upstreamBackup.ts`, `src/lang/*.ts` (the report code and the
  character usage label), `src/ts/storage/bootCache.ts` and `src/ts/storage/journalEligibility.ts` (their
  `oaiTTSConfig.apiKey` exclusions go), and `shared/resources.ts` (the characters cache reason).
- Design:
  - The migration (D7): for each character whose `oaiTTSConfig.apiKey` is not empty, write the credential entry
    and its `llmSecrets` value, then the character's `credentialId`, and only then clear `apiKey`. All of this
    happens in one store transaction before the normalization pass. Running it again with the deterministic id
    finds the entry already there and only finishes the character.
  - The OpenAI TTS paths: the official URL with no character credential keeps `openai-tts` and the global key.
    A character credential goes through `openai-tts-character`. A custom URL with no character credential keeps
    the `ttsCustomUrlNeedsKey` refusal. A keyless custom endpoint keeps `globalFetch` (D3).
  - Upstream import reads an incoming `oaiTTSConfig.apiKey` before the shared normalizer runs on the character,
    adds the credential to the import's registry, and emits the credential metadata and `llmSecrets` values only
    after every character has been converted.
  - Card export already leaves out `oaiTTSConfig` (`src/ts/characterCards.ts`). The plan keeps it that way.
- Tests: the migration, covering a key present, an empty key, a run interrupted after the credential write and
  then repeated, and the order relative to `normalizeRecords` (with V6: show a key lost when the order is
  swapped); the normalizer dropping an incoming `apiKey`; upstream import making a credential with its report
  code; upstream export rebuilding the key only with `includeSecrets`; the `openai-tts-character` row (a wrong
  character, a different stored base URL, an unbound credential); `credentialsUsing` with characters; plugin
  `getChar` carrying no key.
- Guides: [characters-modules](../structure/characters-modules.md), [media-aux](../structure/media-aux.md) TTS,
  [llm-requests](../structure/llm-requests.md) credentials, [backup-sync-hub](../structure/backup-sync-hub.md) (the
  compatible export bullet), [plugin-data-access](../structure/plugin-data-access.md) if it describes character reads.

### 5. Remove the Hide API Keys checkbox and close out (_small_)

Depends on 3 and 4.

- Files: `src/ts/setting/advancedSettingsData.ts` (the item and its id in `advanced.featureAccess`),
  `src/lang/*.ts` (`hideApiKeys`; the Korean section description at `ko.ts` that mentions API key masking, and its
  counterparts), `shared/database.ts` (the compatibility comment on `hideApiKey`), the settings data tests that
  list the item, and `docs/backlog/known-issues.md` only if an entry describes this gap.
- Design: D9. Then `rg -n "hideApiKey|hideText=\{settings" src shared server` finds only the type, the section
  list and the normalizer, and no credential value is read in `src` outside tests, checked by field name and by
  aliases (for example `config.key` in `stableDiff.ts`), not by one expression.
- Tests: the settings section tests no longer list `display.hideApiKey`. A stored `ui.hideApiKey` still
  normalizes and round-trips through upstream import and export.
- Guides: [settings-i18n](../structure/settings-i18n.md) if it lists the item; [ux-copy](../ux-copy.md) if the
  section description changes.
