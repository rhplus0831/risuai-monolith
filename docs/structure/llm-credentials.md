# LLM Credentials: Named Keys, Write-Only Secrets, Auxiliary Operations

## Scope

- Resolve the credential a model sends: the credential slot a model accepts, a named API key and its binding, and the
  provider default keys. Add or change a write-only credential leaf or an auxiliary `/proxy2` operation. Change the
  secret projection of request output (`redact.ts`) or the API Keys tab. See [credentials](#credentials),
  [redaction](#redaction) and [key settings pages](#key-settings-pages).
- Model resolution, preset slots, provider requests and adapters belong to [LLM requests](llm-requests.md). Neighboring
  owners cover [credential storage](persistence.md), [credential writes](resource-sync.md#credential-writes), the
  [credential routes](server-resources.md#credential-routes) and the tab's
  [keyed auxiliary calls](network-jobs.md#auxiliary-credentials).

## Files

Each module's rules are in its doc comments (module header, then the named exports); an entry names the path, its role,
and what to look up.

### Credentials

- `shared/llm/credentialSlots.ts` `credentialSlotOf`: the named-key type a model accepts, and the provider and model
  exceptions (`CREDENTIAL_TYPES` in `shared/database.ts`).
- `CHARACTER_TTS_CREDENTIAL_TYPES` in `shared/llm/credentialSlots.ts` admits OpenAI/custom keys for character speech.
  `credentialsUsing` includes every character binding, even with speech disabled, in the key deletion confirmation.
  Values stay in `llmSecrets.credentials.<id>.key`; only the server's `openai-tts-character` row reads them.
- `shared/llm/credentialBinding.ts` `resolveCredentialBinding`: the one binding decision the tab and the server share,
  with its refusal reasons in order.
- `src/ts/model/credentials.ts`: the tab's readers: `credentialFor`, `credentialsAccepted` (the select options),
  `credentialsUsing` (the delete confirmation), and `credentialStatusFor` (the discovery key gate `keySet` and the
  refresh identity `keyVersion`).
- `src/ts/model/openrouter.ts`, `src/ts/model/nanogpt.ts`, `src/ts/model/ollama.ts`: discovery and account fetches with
  the edited profile through [auxiliary credentials](network-jobs.md#auxiliary-credentials). See the module headers for
  the keyless NanoGPT and local Ollama paths.
- `server/src/llm/credentials.ts` `resolveCredential`, `defaultCredentialKey`: the server's resolver over the plaintext
  keys; refusal messages are `server/src/llm/messages.ts` `errors.credential*`.
- `shared/llmSecrets.ts` `WRITE_ONLY_KINDS`: the credential leaves, route and merge rules of the write-only `llmSecrets`
  and auxiliary `secrets` records, with the path codec, `writeSecret`, `maskSecrets` and `secretValues`.
- `server/src/llm/auxOps.ts` `AUX_OPS`, `planAuxOp`: the `/proxy2` auxiliary operations and their plan; the `planAuxOp`
  comment owns the profile and character rules. `server/src/app.ts` `auxCredential` (over `resolveCredential`) and
  `auxRecords` supply its stored inputs.
- `shared/auxTargets.ts`: the endpoint resolvers of the stored-target rows, shared by the server rows and the tab
  callers ([auxiliary credentials](network-jobs.md#auxiliary-credentials)).

### Redaction

- `server/src/llm/redact.ts`: `collectSecrets`, `createRedactor`, and re-exported `REDACTED`/`redactHeaderText` from
  `shared/logRedaction.ts`. The secret projection shares credential-header, query-value and URL userinfo masking with
  the [tab log](network-jobs.md#state).

### Key settings pages

Each component's contract is the JSDoc block at the top of its `<script>`.

- `src/lib/Setting/Pages/ApiKeysSettings.svelte` (`API_KEYS_SETTINGS_MENU`): named keys and bindings. It hosts
  `src/lib/Setting/Pages/Model/ProviderDefaultKeys.svelte`, the editor for default keys shared with media and TTS. See
  its header for when those rows appear.
- `src/lib/UI/GUI/CredentialSelect.svelte`: the per-profile key select.

## Flows

- The tab sends [keyed auxiliary calls](network-jobs.md#auxiliary-credentials) through `auxFetch` to `/proxy2`. The
  `openai-completions` and `google-count-tokens` operations retain their JSON response contracts for compatibility. The
  tab uses the [server token route](tokenizers.md#flows) for Google counts.
- [Credential writes](resource-sync.md#credential-writes) have their own queue.

## State

- `db` fields:
  - Keys per provider: the flat defaults (`llmSecrets` flat fields, `OaiCompAPIKeys`); a custom model and the reverse
    proxy have none. Auxiliary service keys live in the `secrets` record. `WRITE_ONLY_KINDS` lists both records'
    credential leaves; their other fields are readable.
  - Named API keys: `credentials` (records), `llmSecrets.credentials.<id>.key` (values), and the profiles'
    `credentialId`.

## Coupling

- `WRITE_ONLY_KINDS` drives the credential routes ([server resources](server-resources.md#credential-routes)), the
  masked resource kinds (`server/src/data/kinds.ts`), the tab's masked state ([persistence](persistence.md#resources)),
  the archive scrub ([server backups](server-backups.md#archive-export-and-import)) and `collectSecrets`. A leaf added
  there is masked, write-only and redacted on all of these paths.
- A `shared/auxTargets.ts` resolver change moves the tab caller's URL and the server's admitted endpoint together; they
  must stay equal or the row refuses ([auxiliary credentials](network-jobs.md#auxiliary-credentials)).
- The request layer's `server/src/llm/settings.ts` `loadAuxiliarySecrets` and `loadStoredSecrets` read redaction inputs
  that stay out of the request database ([server request layer](llm-requests.md#server-request-layer)). Slot and
  named-key refusals stay identical across runtimes, and adapters use the resolved key
  ([LLM request invariants](llm-requests.md#invariants)).

## Invariants

- `redact.ts` owns the secret projection of logs, errors, notices, callbacks, and tool records; model answer text
  remains unredacted. A new credential field joins `WRITE_ONLY_KINDS`, which `collectSecrets` reads.
- Auxiliary `secrets` values never enter a request's `db`. The redactors built over a request's `db` add them
  separately: `loadAuxiliarySecrets` in `createLlmRequests`, `secretValues(scope.db, "secrets")` in the job's tool,
  memory and translation services. The `/proxy2` and embedding redactors hold only the credentials their own requests
  use.

## Recipes

- Add a credential leaf: list it in `shared/llmSecrets.ts` (`FLAT_SECRET_FIELDS` and the other lists, or their `AUX_`
  forms for the `secrets` record), in the record's `SECTION_FIELDS` (`shared/sections.ts`) and in its normalizer
  ([persistence](persistence.md#resources)). A keyed auxiliary call also needs an `AUX_OPS` row and an `auxFetch` caller
  ([auxiliary credentials](network-jobs.md#auxiliary-credentials)).
- A new provider's named-key row: see the provider recipe in [LLM requests](llm-requests.md#recipes).

## Tests

- Focused:
  `pnpm --silent test:agent shared/llm/tests/credential* shared/tests/auxTargets.test.ts src/ts/model/tests/credentials.test.ts server/src/tests/{llmSecrets,auxOps,auxiliarySecrets}.test.ts`.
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
