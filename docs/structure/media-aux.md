# Media and Auxiliary Features: TTS, Image Generation, Media, Playground

## Scope

Use this guide for speech synthesis and its plugin hooks, image generation, image detection and compression, the
aux-model selector, and playground tools.

- Playground shell and routing belong to [UI](ui-theming.md#scope) and [app shell](app-shell.md#router). Follow
  [tokenizers](tokenizers.md#tab-token-counting) for `PlaygroundTokenizer`, [embeddings](embeddings.md#ui) for
  `PlaygroundEmbedding`, [MCP](mcp.md) for `PlaygroundMCP`, and [scripts and triggers](scripts-triggers.md) for
  `PlaygroundSyntax` and `PlaygroundParser`.
- Follow [translation](translation.md) for translator settings, presets, stored translations and bilingual display,
  [model preset slots](llm-requests.md#model-preset-slots) for request routing, and [inlays](chat-pipeline.md#inlays)
  for inlay storage.

## Files

### TTS

- `src/ts/process/tts.ts`: character speech (`sayTTS`, `stopTTS`) and voice lists for
  `src/lib/SideBars/CharConfig.svelte`. Its module header owns cancellation, hook order, and the synthesis cache.
  `sayTTS` runs Web Speech and VITS itself and plays buffered audio through `playAudio`, except GPT-SoVITS with a
  non-default volume, which it runs through `runPostprocessorPipeline` and `playProcessedAudio`. `synthesize` holds the
  buffered provider requests. `sharedSynthesis` coalesces identical requests and keeps the raw-audio LRU
  (`MAX_SYNTHESIS_ENTRIES`, `MAX_SYNTHESIS_BYTES`).
- `sovitsReference` shares concurrent GPT-SoVITS reference loads for the same content name across different lines. It
  keeps one base64 clip up to `MAX_REFERENCE_BYTES` before encoding, only after verifying the content hash.
  `clearTTSCache` drops it and prevents pending reads from restoring it. Mutable names are read for each synthesis.
- `src/ts/process/ttsHooks.ts`: plugin hook registry. Start with `BeforeTTSContext`, `AfterTTSContext`, and
  `runHookPipeline`.
- Voice configuration defaults are in `src/lib/SideBars/CharConfig.svelte` and `shared/characters.ts`.

### Image generation

- `src/ts/process/stableDiff.ts`: `stableDiff` builds the emotion prompt, `generateAIImage` handles image delivery, and
  `generateAIImageForProvider` holds backend requests. See the module header for the provider list and cancellation
  rules, and `applyImageOrientation` for the NovelAI size adjustment.
- NovelAI and WaveSpeed use existing inline reference bytes when present. For
  [new uploads](settings-i18n.md#media-storage-and-hotkey-pages), `uploadedReference` reads the asset at generation time
  with the caller's signal. A missing uploaded asset stops the request.
- The NovelAI picker and request use `vibeInformation` in `src/ts/process/naiVibe.ts` to match finite numbers, including
  zero and numeric strings. With a selected Vibe model, missing Information Extracted defaults to 1. An unmatched
  selection omits both reference and strength. If no Vibe model is selected, `defaultVibeModel` maps the current image
  model to a set of encodings and generation uses the first one.
- `src/ts/process/naiCharacterPrompts.ts`: `buildNAICharacterPrompts` builds the NovelAI v4 and v4.5 per-character
  captions and `characterPrompts` from `NAIImageGenOptions` (`shared/naiImageOptions.ts`); `naiEmphasis` converts
  SD-style parentheses to NovelAI emphasis.

### Media

- `src/ts/media/index.ts`: the entry, naming its consumers. `src/ts/media/imageType.ts` `getImageType`;
  `src/ts/media/compressImage/compressImage.ts` `compressImage`; `src/ts/media/compressImage/lossyCompression.ts`
  `doLossyCompression`, which rejects decode and canvas failures. JPEG detection accepts bytes after the end marker.
  When canvas WebP encoding is unavailable, exports keep the PNG fallback for PNG, GIF and BMP to preserve transparency.

### Playground

`src/lib/Playground/PlaygroundMenu.svelte` creates or reuses the `§playground` character for playground chat. Its
`tools` map gives each `PlaygroundStore` id a component loaded on first use through `lazyComponent`.

| Component                 | Purpose                                                         |
| ------------------------- | --------------------------------------------------------------- |
| `PlaygroundJinja`         | Jinja renderer                                                  |
| `PlaygroundImageGen`      | Image generation preview                                        |
| `PlaygroundSubtitle`      | LLM, OpenAI Whisper, or local Transformers Whisper → WebVTT/SRT |
| `PlaygroundImageTrans`    | multimodal image-text translation                               |
| `PlaygroundTranslation`   | translation tool                                                |
| `PlaygroundDocs`          | live CBS docs from `registerCBS`                                |
| `PlaygroundInlayExplorer` | browse and delete inlays; audio and video load on Preview       |
| `ToolConversion`          | SillyTavern prompt JSON → presets (`promptConvertion`)          |

`PlaygroundImageTrans` sends a newly picked image in auto mode, or the selected source pixels at their original
dimensions in manual mode. Cancelling the picker preserves the current image and sends no request. The manual canvas
reserves one-finger drags for cropping and allows pinch zoom. Only releasing the pointer that started the crop makes it
ready to translate. Cancellation or loss of capture during the drag clears the selection. Clearing the JSON result
restores the source image immediately, even when the editor disappears without firing a change event. Nonempty edits
redraw on change.

`PlaygroundInlayExplorer` resolves the current image key through `getInlayMedia` and uses `LazyFileSrc` near the
viewport. It requests a 256-pixel thumbnail in direct mode and holds the original in the
[asset fallback](assets.md#asset-sources).

### Settings

- `src/lib/Setting/Pages/Model/AuxModelSelectors.svelte`: the model preset's `seperateModelsForAxModels` toggle and the
  `auxSlots` picker (`ProfileSlotSelect`). Edits target `editedModelPreset`.

## Flows

- The `src/lib/ChatScreens/Chat.svelte` speech button reads the original message or raw streaming text even while a
  translation is shown. The `speak` command in `src/ts/process/command.ts` sends its argument to `sayTTS` for a
  character. A truthy `ttsMode` exposes `stopTTS` in the `src/lib/ChatScreens/DefaultChatScreen.svelte` menu.
- With `ttsAutoSpeech` enabled, `server/src/prompt/runner.ts` posts a `tts` job notice containing the character id and
  text. `src/ts/network/jobChannel.ts` ignores the notice in host mode. Otherwise it looks up the non-group character in
  the receiving tab and calls `sayTTS` with the notice text.
- Emotion images: a server send with `viewScreen === "imggen"` and `inlayViewScreen` off asks the tab's `imggen`
  callback in `jobChannel.ts`. Host mode answers false without generating a local display image. Otherwise `stableDiff`
  requests a prompt on the job's chat and plugin context, then uses the tab's image settings to update `CharEmotion`.
  The callback carries the job's cancellation and answers `shown !== false`.
- Inlay images: the server's inlay screen (`runInlayScreen` in `server/src/prompt/postProcess.ts`, from `runner.ts`),
  the `v2ImgGen` trigger effect (`server/src/prompt/triggers.ts`), and Lua `generateImage` all call `generateImageInlay`
  (`server/src/lua/bindings.ts`), the `generateImage` callback. The tab (`jobChannel.ts`) answers with
  `generateAIImage(..., "inlay")` under the job's signal, then calls `writeInlayImage` with the still-wanted check and
  returns the stored id. The server accepts the id only if both the image inlay record and its media file exist.
- For an image command in the reply, the runner writes `[Generating...]` before asking the tab for images one at a time.
  It writes the completed reply after the callbacks return.
- The server turns that id into `{{inlay::id}}`: the inlay screen puts it in the reply text, `v2ImgGen` in its output
  variable, and Lua returns it to the script. On ordinary failure the screen drops the command, `v2ImgGen` writes
  `"null"`, and Lua returns an error string.
- Lua `generateImage` options are validated on the server before dispatch
  ([Lua callbacks](scripts-triggers.md#lua-callbacks-to-the-tab), `parseLuaImageOptions`). The tab forwards only
  `landscape` or `portrait`, an array `characters`, a boolean `use_coords`, and a nonempty name within
  `MAX_LUA_INLAY_NAME_LENGTH` (`shared/jobs.ts`). `writeInlayImage` defaults the name to the id.
- Only the NovelAI branch of `generateAIImageForProvider` reads the forwarded `characters` and `use_coords`, through
  `buildNAICharacterPrompts`. Other backends ignore them.

## State

- The `character` type in `shared/database.ts` owns `ttsMode` and per-character speech options. Global speech and image
  settings, including `ttsAutoSpeech` and `sdProvider`, use `settings.memoryTranslateMedia`. Separate credential fields
  follow `shared/sections.ts` and [credential links](settings-i18n.md#renderers-and-credential-links).
  `CredentialStatusLink.svelte` names the voice and image pages that link to the owning key input.
- `CharEmotion` is tab-local state keyed by character. See `deliverGeneratedImage` for the generated emotion entry.
- The model preset stores `auxSlots` and `seperateModelsForAxModels`. `seperateModels.<mode>` is a derived legacy root
  from `modelPresetRootValue` and `modelIdOfSlot` in `shared/sections.ts`. A disabled or unset auxiliary route can use
  the sub slot at request time while its legacy root still reflects its own stored slot.

## Coupling

- The v3 host in `src/ts/plugins/apiV3/v3.svelte.ts` registers TTS hooks and removes them on plugin unload. TTS reads
  registry snapshots through `ttsHooks.ts`.
- `runVITS` in `src/ts/process/transformers.ts` returns WAV bytes to `tts.ts`, which owns playback and Stop.
- OpenAI-compatible speech binds `oaiTTSConfig.credentialId` to an OpenAI or custom named key, picked in
  `CharConfig.svelte` beside a global-key option; a missing or incompatible binding stays visible there. `synthesize`
  sends a bound character as `openai-tts-character` with its id and no key, and the official URL with the global
  `openAIKey` as `openai-tts`. The custom-URL refusal, the keyless path, DALL-E/Imagen, and Whisper follow
  [network jobs: Auxiliary credentials](network-jobs.md#auxiliary-credentials).
- ElevenLabs, NovelAI, Hugging Face, and Fish Speech speech, their voice and model lists, and the NovelAI, Stability,
  fal.ai, OpenAI-compatible, and WaveSpeed image requests send a stored `secrets` key through `auxFetch` rows
  ([auxiliary credentials](network-jobs.md#auxiliary-credentials)); without a key they keep `globalFetch` (Stability
  `fetchNative`), except WaveSpeed, which alerts that a key is needed. `fetchAuxiliaryAudio` in `tts.ts` buffers the
  keyed audio as `globalFetch` does.
- `sayTTS`'s doc comment owns Hugging Face's translation, 503 retry, and HTTP alert. The retry also accepts a JSON media
  type with parameters such as a charset.
- Stability sends the serialized multipart bytes and their `content-type` unchanged on both transports; see
  `generateAIImageForProvider` and the [network wrappers](network-jobs.md).
- VITS model import uses `registerOnnxModel` in `src/ts/process/transformers.ts` and the
  [asset queue](assets.md#asset-queues). See `MAX_ONNX_MEMBER_BYTES` for the batch framing allowance.
- In `PlaygroundSubtitle.svelte`, `transcribeLocally` calls `initTransformers` before loading Whisper so it uses the
  same [model cache](embeddings.md#state) as local embeddings. It decodes the original file to 16 kHz mono PCM and lets
  Transformers merge overlapping Whisper windows. The picker lists only codes accepted by Whisper and defaults to
  English. Only the OpenAI video path re-encodes audio as MP3. `runWhisperMode` passes the decoded buffer's sample rate
  to the encoder so the audio stays in sync with the original video. A failed Whisper HTTP response stops the run before
  translation.
- `makeWebVtt` formats local Whisper cues before translation and LLM cues before preview. A missing end uses the next
  start or media duration. Without a finite duration, the final LLM cue lasts five seconds.

## Invariants

- Provider discriminators are literal and case-sensitive. See `sayTTS` and `generateAIImageForProvider` for the values.
  Character creation/import maps `ttsMode: 'none'` to `''`; normalization of an existing character preserves the
  supplied value.
- Keep `sayTTS`'s hook and cancellation contract for both buffered playback paths. `stopTTS` has tab-wide scope across
  [concurrent chats](chat-pipeline.md#limitations).
- `sayTTS` skips blank text after quote filtering and preprocessing. OpenAI `pcm` stays raw in the cache and audio
  hooks. If the final MIME type is `audio/pcm`, `decodeOpenAIPcm` reads mono 24 kHz signed 16-bit little-endian samples.
- Hugging Face TTS trims model-id whitespace and trailing slashes for both the request URL and synthesis cache key.
- Keyed answers pass the server's credential-echo checks. Exact string echoes include short credentials.
  `Redactor.carries` in `server/src/llm/redact.ts` checks substrings for credentials of at least six characters. Binary
  successes can stream with a media MIME type or recognized media signature. Other inspected responses have a 16 MiB
  decoded limit. See [auxiliary credentials](network-jobs.md#auxiliary-credentials).
- `synthesisCacheKey` names every parameter of a buffered provider request that comes from the character or the
  endpoint, except credentials. A parameter left out replays cached audio after the setting changes. The key holds the
  untranslated text and no translator setting, so after a translator change VOICEVOX and non-English Hugging Face replay
  cached audio made from the old translation. A `ttsMode` without a key case makes `sayTTS` return without speech.
- Buffered provider requests run on the shared synthesis signal, which aborts only when the last waiting `sayTTS` run
  leaves. Provider alerts therefore fire once per shared request. Cached audio lasts for the tab: only tests call
  `clearTTSCache`.
- `generateAIImage(..., "inlay")` returns a URI. Persist it through `writeInlayImage` only when an inlay reference is
  needed. `PlaygroundImageGen.svelte` displays the preview URI directly.
- Preserve the persisted `seperateModelsForAxModels` spelling. For `submodel` and auxiliary request routing see
  [LLM requests](llm-requests.md#model-preset-slots) and `resolveSlotProfile`.

## Recipes

### Add a TTS provider

- Add `ttsMode` and provider controls in `src/lib/SideBars/CharConfig.svelte`, character fields in `shared/database.ts`,
  shared defaults in `shared/characters.ts`, and provider defaults in `CharConfig.svelte`. In `src/ts/process/tts.ts`,
  add a `synthesize` case and a `synthesisCacheKey` case for a buffered provider, or a `sayTTS` branch for a player like
  Web Speech. Global settings follow [persistence](persistence.md#recipes). Verify the manual button, auto speech,
  `speak`, `stopTTS`, and hooks.

### Add an image backend

- Add a branch in `generateAIImageForProvider` in `src/ts/process/stableDiff.ts`, preserving `generateAIImage`'s
  cancellation boundary and `deliverGeneratedImage` for inlay/emotion delivery. Add controls in
  `src/lib/Setting/Pages/ImageGenerationSettings.svelte` (`/settings/image-generation`). Persisted fields follow
  [persistence](persistence.md#recipes). Verify `runInlayScreen`, triggers, and the playground.

### Change aux routing

Check `resolveSlotProfile` in `shared/llm/modelSlots.ts`, `ModelModeExtended` in `shared/llm/request.ts`, the model
preset's slot normalization in `shared/presets.ts`, and `AuxModelSelectors.svelte` together.

### Change media compression

`src/ts/media/imageType.ts` first, then the compressors. Run the tests under `src/ts/media` and
`src/ts/process/files/tests/inlays.test.ts` (the inlay image-type path).

## Tests

Runner, slow-test, and timing rules belong to [test-harness](test-harness.md). This area has no `slow` tests.

- Browser specs: `e2e/welcomeAndChatSettings.spec.ts` mounts the playground pages and `e2e/recordsCharacters.spec.ts`
  creates and reopens playground chat.
- TTS: `pnpm --silent test:agent src/ts/process/tts*.test.ts`.
- Image generation:
  `pnpm --silent test:agent src/ts/process/{imageDelivery,imageAuxCredentials,naiCharacterPrompts}.test.ts`.
- Keyed and keyless transports per provider: `ttsAuxCredentials.test.ts` and `imageAuxCredentials.test.ts`.
- Job notices and image callbacks: `pnpm --silent test:agent src/ts/network/jobChannel*.test.ts` and
  `pnpm --silent test:agent server/src/tests/{promptTail,luaBindings}.test.ts`.
- Media: `pnpm --silent test:agent src/ts/media`.
- `ttsPlayback.test.ts` substitutes provider requests and browser audio so tests can control playback and Stop.
- `imageDelivery.test.ts` replaces provider requests and prompt generation and controls image loading.
- `auxFetchJson` abort: [network tests](network-jobs.md#tests).
- Playground: `pnpm --silent test:agent src/lib/Playground` (CBS docs search, single and bulk translation direction,
  image crop selection and cancellation, clearing image overlays, inlay explorer previews, Whisper cache selection,
  windowing and errors, MP3 headers, subtitle preview, downloads, cleanup and abort).
- Not tested: full provider request-body coverage, real audio decoding, Stop-menu visibility, and interactions in this
  guide's playground tools beyond CBS docs search, image-preview retry, inlay preview and deletion, and the translation
  and subtitle paths above.

## Known Hazards

### Limitations

- Speech settings and the VITS model `vits` are head-local (`HEAD_LOCAL_CHARACTER_FIELDS`). A chat pinned to a
  [character version](characters-modules.md#character-versions) speaks with the head's voice: the speech button and the
  `tts` notice read the stored record, and `speak`'s effective view reads them from the head. A merge keeps the target's
  model, no snapshot holds one, and a cloned snapshot (`extractVersionAsCharacter`) has none to export. Decision:
  Character Versions plan audit, 2026-12-08 ([report](../reports/audits/plan-runner/character-versions-2026-12-08.md)).
