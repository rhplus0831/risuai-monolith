## `src/ts/process/stableDiff.ts`

> [!NOTE]
> **CSV Correction Note**: Clean lexical `codeLines` / `commentLines` / `blankLines` and closure-inclusive AST complexity metrics (`inclMaxCyclomatic`, `inclMaxCognitive`, `inclMaxNesting`, `inclMaxAwait`) for this file are published in [03-all-files-statistics.csv](../03-all-files-statistics.csv). See [02-measurement-methodology-and-criteria.md](../02-measurement-methodology-and-criteria.md) for the `ts.createScanner` correction.

- **Tier**: `T3_1000to1999_selected`
- **Verdict**: `Partial extraction`
- **Priority**: `P3`
- **Necessity**: **59 / 100** | **Risk**: **49 / 100**
- **Overall Confidence**: `High`

### 1. Quantitative Profile

Baseline commit `433a985e0d7ed342f3b24d31fbf9d1e139870ec7` (dossier + direct file reads).

| Metric                          | Value                                                                                                                                                               | Tag           |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| Total lines                     | 1,149 (`code`: 1,096, `comment`: 39, `blank`: 14)                                                                                                                   | `[M]`         |
| Bytes / est. tokens (`bytes/4`) | 47,608 bytes / ~11,902 tokens                                                                                                                                       | `[M]` / `[E]` |
| Callables / named functions     | 28 callables / 18 named functions                                                                                                                                   | `[M]`         |
| Max function length             | `generateAIImageForProvider` — **895L leaf fn** (`L229–1123`); >50L: 2 (`stableDiff` 75L, `generateAIImageForProvider` 895L); >100L: 1; >200L: 1                    | `[M]`         |
| Max cyclomatic complexity       | **141** (`generateAIImageForProvider`, `L229`); avg 9.83, sum 177                                                                                                   | `[M]`         |
| Max cognitive complexity        | **295** (`generateAIImageForProvider`, `L229`)                                                                                                                      | `[M]`         |
| Max nesting depth               | 5                                                                                                                                                                   | `[M]`         |
| Imports (value / type)          | 21 (16 value / 5 type)                                                                                                                                              | `[M]`         |
| Exports (value / type)          | 3 value (`stableDiff`, `generateAIImage`, `applyImageOrientation`) / 1 type (`ImageGenerationOptions`)                                                              | `[M]`         |
| Fan-in (prod / test)            | 2 prod (`PlaygroundImageGen.svelte` static, `jobChannel.ts` dynamic) / 2 test (`imageDelivery.test.ts` 1,241L/33 cases, `imageAuxCredentials.test.ts` 206L/2 cases) | `[M]`         |
| Module mutable bindings         | 0 (`svelteRunesTotal`: 0)                                                                                                                                           | `[M]`         |
| Async functions / `await` count | 7 async functions / 39 `await`s                                                                                                                                     | `[M]`         |
| Side-effect indicators          | 10 `fetch` calls, 1 timer (`pollingDelay`), 1 `storageDom` (`canvas`/`Image` at `L434–436`), 1 `console.warn` (`L491`), 12 `try/catch`                              | `[M]`         |
| Duplicate 8-line windows        | 3 (between `dalle` `L599–621` and `openai-compat` `L951–974`)                                                                                                       | `[M]`         |
| Unreferenced private top-level  | 0                                                                                                                                                                   | `[M]`         |

### 2. Responsibilities & Code Locations

| Responsibility                                                                                                                                                      | Line Range(s) | Key Symbols                                                                          | Approx. Lines | Tag   |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ------------------------------------------------------------------------------------ | ------------- | ----- |
| Emotion-prompt generation & callback guard                                                                                                                          | `L47–121`     | `stableDiff`                                                                         | 75            | `[M]` |
| Delivery (`CharEmotion.update` / `"inlay"`), abortable polling timer, options type & outer abort guard                                                              | `L129–197`    | `deliverGeneratedImage`, `pollingDelay`, `ImageGenerationOptions`, `generateAIImage` | 69            | `[M]` |
| Shared aux JSON wrapper, error stringifier & asset reference loader                                                                                                 | `L200–227`    | `fetchAuxiliaryImageJson`, `imageErrorText`, `uploadedReference`                     | 28            | `[M]` |
| Provider `webui` (Automatic1111 txt2img)                                                                                                                            | `L237–274`    | inside `generateAIImageForProvider`                                                  | 38            | `[M]` |
| Provider `novelai` (v3/v4/v4.5 captions, Variety+, vibe transfer, 1472×1472 canvas character-ref resize, `NAII2I` avatar fallback, ZIP decode, keyed/keyless route) | `L275–582`    | inside `generateAIImageForProvider`                                                  | 308           | `[M]` |
| Provider `dalle` (OpenAI DALL-E 3 via `auxFetchJson`)                                                                                                               | `L583–621`    | inside `generateAIImageForProvider`                                                  | 39            | `[M]` |
| Provider `stability` (multipart `FormData` encoded to bytes for `fetchNative`/`auxFetch`, JSON error guard)                                                         | `L622–673`    | inside `generateAIImageForProvider`                                                  | 52            | `[M]` |
| Provider `comfy` / `comfyui` (workflow JSON templating, seed randomization, `/history/{id}` scoped polling + 404/405 fallback, `/view` download)                    | `L675–817`    | inside `generateAIImageForProvider`                                                  | 143           | `[M]` |
| Provider `fal` (Flux LoRA `urn:`/`civitai:` rewrite, `flux-pro` safety flag, keyed/keyless route)                                                                   | `L818–863`    | inside `generateAIImageForProvider`                                                  | 46            | `[M]` |
| Provider `Imagen` (Google Imagen v4 `sampleImageSize` via `auxFetchJson`)                                                                                           | `L864–919`    | inside `generateAIImageForProvider`                                                  | 56            | `[M]` |
| Provider `openai-compat` (custom endpoint, keyed/keyless route)                                                                                                     | `L920–974`    | inside `generateAIImageForProvider`                                                  | 55            | `[M]` |
| Provider `wavespeed` (LoRA filter, image/character ref, submit + 3 s / 10 min polling + binary download)                                                            | `L975–1121`   | inside `generateAIImageForProvider`                                                  | 147           | `[M]` |
| NovelAI dimension orientation helper                                                                                                                                | `L1130–1149`  | `applyImageOrientation`                                                              | 20            | `[M]` |

Ten case-sensitive provider branches (9 backends: `comfy` and `comfyui` share one) live inside a single **895-line** function (`generateAIImageForProvider`), alongside prompt synthesis, image delivery, DOM canvas resizing, and abortable polling `[M]`.

### 3. Internal Call Structure & External Dependencies

- **Internal call graph** `[M]`: `stableDiff` → `generateAIImage` → `generateAIImageForProvider` → `{ deliverGeneratedImage, pollingDelay, fetchAuxiliaryImageJson, imageErrorText, uploadedReference, applyImageOrientation }`.
- **Fan-out (20 files; 14 value, 6 type-only)** `[M]`:
  - Shared: `shared/auxTargets.ts` (`resolveNovelAIImageTarget`, `resolveOpenAICompatImageTarget`), `shared/jobs.ts` (type, `targetInAudit: true`), `shared/naiImageOptions.ts` (type).
  - Client: `src/lang/index.ts`, `src/ts/alert.ts`, `src/ts/diagnostics/debugLog.ts`, `src/ts/globalApi.svelte.ts` (`targetInAudit: true`), `src/ts/network/auxFetch.ts`, `src/ts/plugins/apiV3/pluginContext.ts` (type), `src/ts/process/index.svelte.ts` (type), `src/ts/process/naiCharacterPrompts.ts`, `src/ts/process/naiVibe.ts`, `src/ts/process/processzip.ts`, `src/ts/process/request/request.ts`, `src/ts/storage/assetClient.ts`, `src/ts/storage/auxSecrets.ts`, `src/ts/storage/chatStore.svelte.ts` (type, `targetInAudit: true`), `src/ts/storage/database.svelte.ts` (type), `src/ts/storage/settingsViews.svelte.ts`, `src/ts/stores.svelte.ts`.
  - External dep: `lodash/random` (used only in `novelai` at `L354–355`).
- **Fan-in (prod)** `[M]`: `src/lib/Playground/PlaygroundImageGen.svelte:5,26` (static, `"inlay"` preview with `createBlankChar()`) and `src/ts/network/jobChannel.ts:1133,1211` (dynamic `import` for `generateImage` and `imggen` callbacks).
- **SCC membership** `[M]`: Not in `inValueStaticSCC` (`[]`), **embedded in the 106-file `inValueAllSCC`** (and 124-file `inAnyEdgeSCC`) via dynamic import from `jobChannel.ts` and outgoing imports to `globalApi.svelte.ts` / `request.ts` / `alert.ts` / `stores.svelte.ts`.

### 4. Shared State, Reactivity, Side Effects & Ownership

- **Module-level mutable state**: **0** bindings (clean!) `[M]`.
- **External state read/mutated & security boundaries** `[M]`:
  - Reads live `settings.memoryTranslateMedia.*` and `settings.secrets.*` (note: in `novelai` `L392` and `wavespeed` `L976` values are captured before `await`s to keep endpoint and options paired across asset reads, whereas `dalle`, `stability`, `comfy`, `fal`, `Imagen`, `openai-compat` read `settings` inline).
  - **Auxiliary credential boundary** (`auxSecretSet` + `auxFetch` / `auxFetchJson`): `novelai-image` (`NAIApiKey`), `openai-dalle` (always `auxFetchJson`), `stability-image` (`stabilityKey`), `fal-image` (`falToken`), `google-imagen` (always `auxFetchJson`), `openai-compat-image` (`openaiCompatImage.key`), `wavespeed-submit` / `wavespeed-result` (`wavespeedImage.key`). Any extraction must preserve keyed-vs-keyless routing identically (`docs/structure/media-aux.md:196`).
  - Mutates `CharEmotion` store via merge-safe functional `update` (`deliverGeneratedImage`, `L137–140`).
  - DOM side effect: creates offscreen `<canvas>` and `new Image()` for NovelAI 4.5 character reference resize (`L434–489`), logging `console.warn` on fallback (`L491`).
  - Calls `alertError` directly across ~20 branches instead of returning structured errors (except on abort, which rethrows `signal.reason`).

### 5. Async Processing, Execution Order & Data Consistency

- **Cancellation contract** `[M]`: Both public entry points (`stableDiff`, `generateAIImage`) check `signal?.throwIfAborted()` before work, after every `await`, and inside `catch` blocks so aborted runs reject with `signal.reason` without calling `alertError` or `deliverGeneratedImage`.
- **Two polling loops** `[M]`:
  - `comfy` / `comfyui` (`L751–777`): checks `Date.now() - startTime >= timeout` before each request, retries once from `/history/{encodeURIComponent(id)}` to `/history` on 404/405, waits via abortable `pollingDelay(1000, signal)`.
  - `wavespeed` (`L1029–1068`): 3 s `pollingDelay` with 10-minute `MAX_WAIT_TIME`, checks `status === "completed" | "failed"`, then downloads output binary via `globalFetch` (without credentials!).
- **Image decode abort cleanup (`novelai`, `L441–489`)** `[M]`: Manually detaches `imageObj.onload`, `imageObj.onerror`, and `signal` abort listener on settle; falls back to original image on decode error while rethrowing abort.
- **Data consistency**: Ephemeral image URIs / in-memory `CharEmotion` store only; callers (`jobChannel.ts:1134`) own `writeInlayImage` persistence `[M]`.
- **Minor error-handling inconsistency observed** `[M]`: In both `dalle` (`L601–607`) and `openai-compat` (`L953–959`), when `returnSdData === "inlay"` and `!da.ok`, it bypasses `imageErrorText(da.data)` and unconditionally alerts `JSON.stringify(da.data)` (turning string errors into quoted JSON strings). Also `openai-compat` (`L971`) does not use `imageErrorText`.

### 6. Git Change Frequency, Churn & Co-Changed Files

- **Stats** `[M]`: `commits30d: 11`, `+226 / -217`, `net30d: +9`, `churn30d: 443`; `commits90d: 21`, `+727 / -513`, `net90d: +214`, `churn90d: 1,240`; `commits100c: 0`. Last commit `d1971155b` (`2026-12-25T04:05:40+09:00`).
- **Top co-changed files (90d; 198 distinct total!)** `[M]`: `imageDelivery.test.ts` (13), `docs/structure/media-aux.md` (8), `src/ts/process/tts.ts` (6), `src/ts/translator/translator.ts` (5), `src/lang/en.ts` (4), `ImageGenerationSettings.svelte` (4), `ImageGenerationSettings.test.ts` (4), `PlaygroundImageTrans.svelte` (4), `ttsPlayback.test.ts` (4), `translatorMedia.test.ts` (4), `src/lang/ko.ts` (3), `src/ts/characters.ts` (3).
- **Observation** `[J]`: High `cochangeDistinct90d` (198) comes from cross-cutting auxiliary-request, credential, and plan-verification sweeps (`7694016f9`, `bf950f38e`, `bd2c5f12f`, `f9ec5ccf6`). Low net growth (+9L in 30d) shows the file is stable in size, yet every provider fix still lands inside the same 895L function.

### 7. Duplication, Dead Code & Over-Abstraction

- **Dossier anomalies verified** `[M]`: `internalDuplicates8Line.totalRepeatedWindows: 3`, sample groups `L599` & `L951` (`signal?.throwIfAborted();` + `returnSdData === "inlay"` block) and `L609` & `L963` (`let img = da?.data?.data?.[0]?.b64_json;`).
  - Confirmed directly in source: `dalle` (`L599–620`) and `openai-compat` (`L951–973`) duplicate the exact 20-line OpenAI `b64_json` response handling block (differing only in `imageErrorText(da.data)` vs `JSON.stringify(da.data)` on `!da.ok`).
- **Repeated boilerplate across providers** `[J]`:
  - `novelai` repeats model-name substring checks (`includes("nai-diffusion-3") || ...`) 4 times (`L299–302, L312–315, L320–322, L371–384`).
  - Every provider manually repeats `signal?.throwIfAborted()` + `alertError(...)` + `return false` / `return returnSdData === "inlay" ? "" : false` (note inconsistent `""` vs `false` return on failure in `webui`, `novelai`, `dalle`, `openai-compat` vs always `false` in `stability`, `comfy`, `fal`, `Imagen`, `wavespeed`!).
- **Unreferenced private top-level**: `0` `[M]`.

### 8. Test Coverage & Regression Risks

**Runtime line/branch coverage not measured (no coverage run in scope).**

- **Direct test files (2 files, 1,447L, 35 cases per dossier)** `[M]`:
  - `src/ts/process/imageDelivery.test.ts` (1,241L, 33 cases): Playground idle-after-reject recovery; Imagen `stableDiff` & inlay; `dalle`/`wavespeed` error text; `imggen` host-mode gate; `CharEmotion` merge safety across **all 10** `sdProvider` labels; uploaded references (`novelai`/`wavespeed`) & missing WaveSpeed ref; NovelAI v4/v4.5 per-character prompts; orientation (`novelai`/`webui`); NovelAI no-key logging; ComfyUI failed `/view`, abort during poll, scoped `/history/{id}`; Stability transport failure, JSON-body rejection, multipart boundary; NovelAI character-ref decode abort; `stableDiff` signal forwarding.
  - `src/ts/process/imageAuxCredentials.test.ts` (206L, 2 cases/blocks expanding over providers): keyed vs keyless transports for `novelai`, `stability`, `fal`, `openai-compat`, and `wavespeed` (plus missing WaveSpeed key alert).
- **Indirect tests verified via `rg`** `[M]`:
  - `src/ts/network/jobChannel.callbackHandlers.test.ts` (mocks `stableDiff`/`generateAIImage`, verifies `imggen` & `generateImage` callback wiring, abort propagation, and Lua option forwarding).
  - `src/ts/process/naiCharacterPrompts.test.ts` (referenced in `media-aux.md:242`).
  - `e2e/recordsCharacters.spec.ts` (playground flow).
- **Untested risky provider branches** `[M]`/`[J]`:
  - `webui`: non-OK response (`""` vs `false`), thrown error, abort.
  - `fal`: `fal-ai/flux-lora` `urn:`/`civitai:` LoRA URL rewrite (`L833–839`), `fal-ai/flux-pro` `enable_safety_checker` deletion (`L843–845`), non-OK/missing image.
  - `Imagen`: non-4.0 model omitting `sampleImageSize` (`L883–888`), non-OK/missing `predictions[0].bytesBase64Encoded`.
  - `openai-compat`: empty URL guard (`L922–925`), inlay vs emotion error paths (`L953–973`).
  - `wavespeed`: `reference_mode === "character"` (`L999–1007`), LoRA filtering (`L985–989`), `timeout` / `"failed"` status / non-OK task poll / empty `outputs` / non-OK image download.
  - `comfy`/`comfyui`: legacy `posNodeID`/`negNodeID` vs workflow `{{risu_prompt}}`/`{{risu_neg}}`/seed substitution (`L708–731`), timeout (`L753–756`), 404/405 fallback to `/history` (`L761–764`), missing output image (`L779–783`).
  - `novelai`: `vibe` matching (`L393–410`), `decrisp`/`sm`/`sm_dyn`/`variety_plus` model gates, `NAII2I` character-avatar fallback (`L509–533`), canvas decode non-abort fallback.
  - `media-aux.md:256` explicitly notes: _"Request-body coverage varies by provider."_

### 9. AI Agent Navigation Cost & Architectural Documentation Accuracy

- **Navigation cost** `[E]`/`[M]`: ~11,902 est. tokens (47,608 bytes — just over `read_file`'s 46 KB limit, needing 2 reads). Raw size is modest, but modifying **one** provider requires navigating an 895L monolithic `if` chain with 141 cyclomatic branches and 295 cognitive complexity!
- **Owning structure guide checked** `[M]`: `docs/structure/media-aux.md` (`### Image generation`, `L33–52`; `### Image callbacks`, `L114–138`; `## Invariants`, `L181–205`; `## Tests`, `L235–257`; `### Limitations`, `L259–265`).
- **Guide accuracy** `[M]`: Accurate and up to date! Matches `sdProvider` case-sensitive literals, `uploadedReference`, `vibeInformation`, `buildNAICharacterPrompts`, `applyImageOrientation`, `jobChannel` callback contracts, and honestly calls out uneven provider request-body test coverage (`L256`).

### 10. Refactoring Design

- **Recommended Verdict & Rationale**: `Partial extraction` (`P3`, highest-priority `P3` candidate right below `P2` threshold; **add missing provider-branch unit tests before moving each provider**). Decomposing `generateAIImageForProvider` (895L, `cyc=141`, `cog=295`) into per-provider leaf modules directly matches the repository's existing `naiCharacterPrompts.ts` / `naiVibe.ts` convention in `src/ts/process/` and turns a 295-cognitive monster into ~30–60L readable provider adapters with zero extra framework layers.
- **Extractable Units**:
  1. `src/ts/process/imageProviders/shared.ts` — shared internal types/helpers (`ImageProviderContext`, `deliverGeneratedImage`, `pollingDelay`, `fetchAuxiliaryImageJson`, `imageErrorText`, `uploadedReference`, `handleOpenAIImageResponse` deduplicating `dalle` `L599–620` & `openai-compat` `L951–973` while preserving exact error-formatting behavior initially).
  2. `src/ts/process/imageProviders/novelai.ts` — `generateNovelAIImage` (`L275–582`, ~308L, plus named model-capability helper removing the 4× repeated `includes("nai-diffusion-...")` checks, and `resizeCharacterReference` helper isolating canvas/Image decode!). Reuses existing `../naiCharacterPrompts`, `../naiVibe`, `../processzip`, and `applyImageOrientation`.
  3. `src/ts/process/imageProviders/comfy.ts` — `generateComfyImage` (`L675–817`, ~143L, isolating workflow templating + scoped-history polling loop).
  4. `src/ts/process/imageProviders/wavespeed.ts` — `generateWavespeedImage` (`L975–1121`, ~147L, isolating LoRA/ref prep + submit/poll/download).
  5. `src/ts/process/imageProviders/simpleProviders.ts` (or individual files only if they grow) — `webui` (`L237–274`), `dalle` (`L583–621`), `stability` (`L622–673`), `fal` (`L818–863`), `imagen` (`L864–919`), `openaiCompat` (`L920–974`) — ~295L combined, avoiding over-fragmentation into 6 tiny 40L files.
  6. Keep `src/ts/process/stableDiff.ts` (~150–180L facade) exporting `stableDiff`, `generateAIImage`, `applyImageOrientation`, and `ImageGenerationOptions`, with a plain `Record<string, ProviderHandler>` or `switch (sdProvider)` dispatch (preserving literal case-sensitive discriminators per `media-aux.md:183`!).
- **Parts That Must NOT Be Separated (& Why)**:
  - Keep `auxSecretSet` + `auxFetch` / `auxFetchJson` / `resolve*ImageTarget` checks strictly inside each provider module right beside its request (never bury credential selection behind a generic config wrapper that could obscure keyed-vs-keyless routing!).
  - Do NOT unify `return ""` vs `return false` on inlay errors during the extraction PR (keep behavior byte-for-byte identical; normalize separately if desired).
- **Proposed File & Directory Structure**:
  ```text
  src/ts/process/
    stableDiff.ts                        # ~160L facade & provider switch
    naiCharacterPrompts.ts               # existing
    naiVibe.ts                           # existing
    imageProviders/
      shared.ts                          # ~90L delivery, pollingDelay, aux JSON, uploadedRef, OpenAI b64 handler
      novelai.ts                         # ~310L NovelAI v3/v4/v4.5 + canvas resize + vibe + i2i
      comfy.ts                           # ~150L ComfyUI legacy/workflow + history polling
      wavespeed.ts                       # ~150L WaveSpeed submit/poll/download
      simpleProviders.ts                 # ~290L webui, dalle, stability, fal, Imagen, openai-compat
  ```
- **Dependencies Before vs After**:
  - Before: `stableDiff.ts` (1,149L, `cyc=141`) → 20 files.
  - After: `stableDiff.ts` (facade) → `imageProviders/*` (each leaf imports only the 3–6 helpers it actually needs; e.g., `lodash/random` and `processzip` move into `novelai.ts` only!).
- **Circular Dependency Prevention Strategy**: `imageProviders/*` never import `stableDiff.ts`. Move `applyImageOrientation` (or pass it in `ImageProviderContext` to `novelai.ts`) so `novelai.ts` doesn't reach back up to `stableDiff.ts`. All dynamic/static callers keep importing `stableDiff.ts` unchanged.
- **Preserving Existing Public APIs**: Exact same exports (`stableDiff`, `generateAIImage`, `applyImageOrientation`, `type ImageGenerationOptions`), exact same `sdProvider` literals, exact same `auxFetch` operation names (`novelai-image`, `openai-dalle`, `stability-image`, `fal-image`, `google-imagen`, `openai-compat-image`, `wavespeed-submit`, `wavespeed-result`).
- **Phased Extraction Sequence**:
  1. Add unit tests for the uncovered provider branches (`webui` errors, `fal` LoRA/flux-pro, `Imagen` non-4.0/errors, `openai-compat` missing URL/inlay, `wavespeed` char-ref/timeout/fail, `comfy` workflow/fallback/timeout, `novelai` vibe/i2i fallback).
  2. Extract `imageProviders/shared.ts` + deduplicate `dalle`/`openai-compat` `b64_json` handling (keeping `imageErrorText` parity exact until separately changed).
  3. Extract `novelai.ts` (largest drop: -308L, isolates canvas/Image + `lodash/random` + `processzip`).
  4. Extract `comfy.ts` and `wavespeed.ts` (the two polling loops).
  5. Extract `simpleProviders.ts` and update `docs/structure/media-aux.md` (`Files` / `Recipes`).
- **Tests to Reinforce Beforehand**: Listed in Phase 1 above (mirrors `media-aux.md:256`).
- **Phase-by-Phase Verification Methods**:
  - `pnpm check:changed`
  - `pnpm --silent test:agent src/ts/process/imageDelivery.test.ts src/ts/process/imageAuxCredentials.test.ts src/ts/process/naiCharacterPrompts.test.ts src/ts/network/jobChannel.callbackHandlers.test.ts`
  - `pnpm check:tests` and `pnpm check:docs` (on phase 5).
- **Anticipated Side Effects & Rollback Procedures**: Note `imageDelivery.test.ts` mocks `../storage/assetClient`, `../network/auxFetch`, `../globalApi.svelte`, etc. — Vitest module mocks still intercept those imports from `imageProviders/*` cleanly since paths resolve to the same modules (verify in phase 2!). Each phase is independently revertible.
- **Tradeoffs / Drawbacks of Separation**: +5 files under `src/ts/process/imageProviders/` and a small `ImageProviderContext` interface; tiny hop from `stableDiff.ts` to the specific provider handler.
- **Expected Agent Efficiency Gains** `[E]`: Fixing or adding one provider (e.g. ComfyUI polling or WaveSpeed LoRAs) drops from ~11.9k tokens (2 reads, scanning an 895L function) to ~1.5–3.5k tokens (1 read, ~70–85% reduction per provider edit!).

### 11. Scoring Breakdown

| Dimension     | Category                       | Max     | Score  | Confidence | Evidence-Based Rationale                                                                                                                                                                                                                                              |
| ------------- | ------------------------------ | ------- | ------ | ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Necessity     | Responsibility entanglement    | 25      | 19     | High       | 9 external image backends + prompt gen + delivery + canvas resize + polling + asset reading stuffed into one 895L function (`L229–1123`). `[M]`/`[J]`                                                                                                                 |
| Necessity     | Change frequency & growth rate | 20      | 6      | High       | `commits90d=21`, `commits30d=11`, `commits100c=0`, `net30d=+9` (Moderate 4–7 band). `[M]`                                                                                                                                                                             |
| Necessity     | Function complexity            | 15      | 15     | High       | **Severe**: `generateAIImageForProvider` (`L229–1123`) is an 895L leaf fn with `cyc=141` (> 140), `cog=295` (> 250), `32 awaits`. `[M]`                                                                                                                               |
| Necessity     | Dependencies & coupling        | 15      | 9      | High       | `fanOut=20` (14 val), `fanInProd=2`, 106-file dynamic `inValueAllSCC`, `cochangeDistinct90d=198`. `[M]`                                                                                                                                                               |
| Necessity     | Agent navigation cost          | 15      | 8      | High       | ~11,902 est. tokens (47.6 KB > 1 byte window), weak internal boundaries inside 895L `if` chain; guide (`media-aux.md`) is accurate. `[M]`/`[E]`                                                                                                                       |
| Necessity     | File size                      | 10      | 2      | High       | 1,149 lines (1,000–1,499 band). `[M]`                                                                                                                                                                                                                                 |
| **Necessity** | **Total**                      | **100** | **59** | **High**   | **P3 (Necessity 50–64, Risk 49 < 55, Lack-of-tests 10 < 12; top of P3).**                                                                                                                                                                                             |
| Risk          | Data consistency & loss risk   | 25      | 7      | High       | Ephemeral image URI generation + merge-safe in-memory `CharEmotion.update`; callers persist inlays. `[M]`                                                                                                                                                             |
| Risk          | Shared state & side effects    | 20      | 12     | High       | 0 module mutable bindings, but 10 HTTP paths, `auxSecretSet` credential boundary, canvas/Image DOM, `setTimeout` polling, `alertError`, `processZip`. `[M]`                                                                                                           |
| Risk          | Lack of tests                  | 20      | 10     | High       | 35 direct cases + mocked `jobChannel` integration tests cover core delivery/credentials/Comfy/Stability/NAI prompts, but significant gaps remain in `webui`/`fal`/`Imagen`/`openai-compat`/`wavespeed`/`comfy` workflow/NAI vibe branches (`media-aux.md:256`). `[M]` |
| Risk          | Async & order dependencies     | 15      | 11     | High       | 7 async fns, 39 awaits, two infinite polling loops with timeouts + abort cleanup, Image onload/canvas `toBlob` abort cleanup, post-await `throwIfAborted()` contract. `[M]`                                                                                           |
| Risk          | Impact on external APIs        | 10      | 5      | High       | 2 prod importers, but owns 9 external API wire contracts, 8 `auxFetch` op names, and case-sensitive `sdProvider` literals. `[M]`                                                                                                                                      |
| Risk          | Circular dependency risk       | 10      | 4      | High       | 106-file dynamic `inValueAllSCC` (`jobChannel.ts` dynamic import); clean leaf `imageProviders/*` modules stay out of it. `[M]`                                                                                                                                        |
| **Risk**      | **Total**                      | **100** | **49** | **High**   | **Moderate risk; reinforce uncovered provider branches before splitting.**                                                                                                                                                                                            |
