# LLM Credentials: Named Keys, Write-Only Secrets, Auxiliary Operations

## Scope

- Change [named API keys and bindings](#credentials), provider defaults, write-only fields, auxiliary `/proxy2`
  operations, [request redaction](#redaction) or the [API Keys tab](#key-settings-pages).
- Follow [LLM requests](llm-requests.md) for model slots and adapters, [persistence](persistence.md) for records,
  [resource sync](resource-sync.md#credential-writes) for saves,
  [server resources](server-resources.md#credential-routes) for credential routes and
  [network jobs](network-jobs.md#auxiliary-credentials) for tab transport.

## Files

### Credentials

- `shared/llm/credentialSlots.ts` `credentialSlotOf` maps model IDs and providers to accepted key types
  (`CREDENTIAL_TYPES` in `shared/database.ts`). `CHARACTER_TTS_CREDENTIAL_TYPES` admits OpenAI and custom keys for
  character speech. Server adapters choose defaults.
- `shared/llm/credentialBinding.ts` `resolveCredentialBinding` defines the shared decision and refusal order.
- `src/ts/model/credentials.ts` provides `credentialFor`, `credentialsAccepted` for select options, `credentialsUsing`
  for deletion and `credentialStatusFor` for discovery (`keySet` and `keyVersion`).
- `src/ts/model/openrouter.ts`, `src/ts/model/nanogpt.ts` and `src/ts/model/ollama.ts` handle profile discovery and
  account reads. See their headers for keyless NanoGPT and local Ollama.
- `server/src/llm/credentials.ts` supplies `resolveCredential` and `defaultCredentialKey`. Refusals use
  `server/src/llm/messages.ts` `errors.credential*`.
- `shared/llmSecrets.ts` `WRITE_ONLY_KINDS` defines write-only leaves, routes and merge rules for `llmSecrets` and
  `secrets`. See the path codec, `writeSecret`, `maskSecrets` and `secretValues`.
- `server/src/llm/auxOps.ts` defines `AUX_OPS` and `planAuxOp`. `server/src/app.ts` supplies `auxCredential` and
  `auxRecords`. `shared/auxTargets.ts` builds stored endpoints for both runtimes.

### Redaction

- `server/src/llm/redact.ts` defines `collectSecrets` and `createRedactor` and re-exports `REDACTED` and
  `redactHeaderText` from `shared/logRedaction.ts`. Header, query and URL userinfo masking is shared with the
  [tab log](network-jobs.md#state).

### Key settings pages

- `src/lib/Setting/Pages/ApiKeysSettings.svelte` (`API_KEYS_SETTINGS_MENU`) lists named keys and profile bindings.
  `src/lib/Setting/Pages/Model/ProviderDefaultKeys.svelte` selects default rows from the edited preset's models, image
  provider and status links for OpenAI and Google.
- `src/lib/UI/GUI/CredentialSelect.svelte` binds a profile. `src/lib/UI/GUI/SecretInput.svelte` queues replacement or
  clearing of a value and shows its masked status.

## Flows

- The API Keys tab edits metadata through `src/ts/storage/collectionStore.svelte.ts`. Both write-only records share the
  separate [credential queue](resource-sync.md#credential-writes). `deleteCredential` leaves bindings intact and queues
  cleanup. Send cleanup only after metadata deletion is saved. The confirmation includes unused profiles and characters
  with speech disabled. `setProfileCredential` with `null` removes a profile binding.
- `credentialFor` checks masked status including pending writes. Server `mergeCredentials` in
  `server/src/llm/settings.ts` joins metadata and stored values for generation and profile discovery.
  `resolveCredential` returns a key, a Vertex account, a refusal or the default decision. An invalid binding never
  selects a provider default.
- `auxFetch` sends the operation and optional profile or character ID to `/proxy2`. `server/src/routes/proxy.ts` calls
  `planAuxOp` with the stored records. See [tab save waits](network-jobs.md#auxiliary-credentials) and
  [proxy routes](self-host-server.md#proxy-routes) for response handling.
- `openai-completions` and `google-count-tokens` retain their JSON contracts for compatibility. Jobs post fixed OpenAI
  memory completions directly. The tab uses the [server token route](tokenizers.md#flows) for Google counts.

## State

- Provider defaults live in `llmSecrets`. An unbound `keyIdentifier` model uses its own `OaiCompAPIKeys` entry. Custom
  models and reverse proxies have no flat default. `secrets` holds auxiliary service keys. Siblings of write-only fields
  remain readable.
- `credentials` holds named-key metadata and `llmSecrets.credentials.<id>.key` holds the value. Model profiles reference
  `credentialId`. Character speech uses `oaiTTSConfig.credentialId`.

## Coupling

- `WRITE_ONLY_KINDS` drives the [credential routes](server-resources.md#credential-routes), masked kinds
  (`server/src/data/kinds.ts`), [tab state](persistence.md#resources),
  [archive scrub](server-backups.md#archive-export-and-import) and `collectSecrets`.
- Keep tab and server endpoint builders aligned. For custom embeddings, `resolveCustomEmbeddingsTarget` appends the path
  before query and fragment. `customEmbeddingRoute` also feeds the [vector cache](embeddings.md#embedding-credentials).
- Follow [request invariants](llm-requests.md#invariants) for adapter routing. `loadStoredSecrets` reads current keys
  again for history shares, including named values still stored after their metadata was deleted.

## Invariants

- Use the shared resolver in both runtimes. Keep masked presence in sync with server acceptance when changing a
  credential type. Test the pending and saved states.
- `redact.ts` masks logs, errors and notices. The request layer refuses callback payloads and remembered tool records
  flagged by `redactor.carries` to preserve protocol values. Model answer text stays unredacted.
- Auxiliary `secrets` stay outside the request `db`. `createLlmRequests` adds `loadAuxiliarySecrets` to the redactor.
  Tool, memory and translation services add `secretValues(scope.db, "secrets")`. The `/proxy2` and embedding redactors
  use the credentials for their own calls.

## Recipes

- For a [new provider](llm-requests.md#recipes), add a `credentialSlotOf` row, prefer `arg.key` in the adapter and cover
  it in `shared/llm/tests/credentialSlots.test.ts`. A new key type needs a `CREDENTIAL_TYPES` entry and
  `language.sharedApiKeys.types` and `language.sharedApiKeys.defaults` strings. Check the default key editor's path map.
- Register a new leaf in `shared/llmSecrets.ts` (`FLAT_SECRET_FIELDS` or the appropriate nested or map list, `AUX_`
  lists for `secrets`), `SECTION_FIELDS` in `shared/sections.ts` and the [normalizer](persistence.md#resources).
- For a keyed auxiliary call, add an `AUX_OPS` row and an `auxFetch` caller. Check `auxiliarySettingsOps` in
  `src/ts/network/auxFetch.ts` for the [required save waits](network-jobs.md#auxiliary-credentials).

## Tests

- Focused:
  `pnpm --silent test:agent shared/llm/tests/credential* shared/tests/auxTargets.test.ts src/ts/model/tests/{credentials,discovery}.test.ts src/lib/UI/GUI/SecretInput.test.ts server/src/tests/{llmSecrets,auxOps,auxiliarySecrets}.test.ts`.
- Write-only kinds: `server/src/tests/llmSecrets.test.ts`, `auxiliarySecrets.test.ts` (its leaf inventory is independent
  of `WRITE_ONLY_KINDS`), `shared/tests/auxTargets.test.ts`, and `auxOps.test.ts` for `planAuxOp`.
- `e2e`: `e2e/apiKeys.spec.ts` (key editing and profile binding through the real server).
- Browser check outside the gate: `util/playwright/checkCredentialTraffic.mjs` (coverage and exclusions in the file).

## Known Hazards

### Limitations

- The `/proxy2` media, memory, and count rows (`AUX_OPS` rows without a `slot`) use their stored default keys, or the
  character's bound key for `openai-tts-character`, and accept no profile; discovery and NanoGPT account rows accept a
  matching profile. See `server/src/llm/auxOps.ts` `planAuxOp`. Decision: owner, 2026-11-10 (known-issues review): the
  profile editor's model list was the case that mattered.
- A stored-target `/proxy2` row (`novelai-image`, `openai-compat-image`, `custom-embeddings`, `deeplx-translate`,
  `openai-tts-character`) sends the stored key to the endpoint resolved from the stored URL, from the server's network:
  `localhost` there is the server host, and an address only the browser's machine reaches fails with the provider error.
  A stored `http:` URL is trusted as the owner's configuration, as a custom model URL with a named credential is; URL
  userinfo is refused. Decision: Auxiliary Secrets Write-Only plan D3 and D5, 2026-12-02.
