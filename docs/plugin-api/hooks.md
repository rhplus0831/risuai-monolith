# Hooks and Transforms

Part of the [Risuai Plugin Development Guide](README.md).

## Script Handlers

Modify content at different processing stages:

```javascript
// Add handler for display output
await Risuai.addRisuScriptHandler("display", async (content) => {
  // Modify content before display
  return content.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
});

// Add handler for user input
await Risuai.addRisuScriptHandler("input", async (content) => {
  // Process user input before sending
  return content.trim();
});

// Remove handler
await Risuai.removeRisuScriptHandler("display", handlerFunction);
```

**Available modes:**

- `'display'` - Modify content before showing to user
- `'output'` - Modify AI output
- `'process'` - Modify content during processing
- `'input'` - Modify user input

### Read-only transform continuations

Handlers invoked by a tab-side `editdisplay` or `editprocess` transform cannot write durable character, chat, settings or asset data through the v3 data APIs. This includes display rendering and `parseRisuChat(text, { processRegex: true })`'s process handlers. Job-callback hooks dispatched during generation keep their normal write behavior.

Refusal logs `console.warn` naming the API, returns without writing, and does not throw or fail the transform:

| API                                                                                              | Result while read-only                                                                             |
| ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| `setCharacter`, `setChar`, `setCharacterToIndex`, `setChatToIndex`                               | `undefined`; no changes                                                                            |
| `setDatabase`, `setDatabaseLite`                                                                 | `undefined`; the entire call is skipped, including plugin custom keys; use `pluginStorage` instead |
| `changeColorScheme`, `setColorScheme`, `changeTextTheme`, `setCustomTextTheme`, `checkCharOrder` | `undefined`; no changes                                                                            |
| `setArg("another-plugin::key", value)`                                                           | `undefined`; no changes                                                                            |
| `sendChat`                                                                                       | `false`; no message or job is started                                                              |
| `saveAsset`                                                                                      | `""` (no saved path); no asset is written                                                          |
| `parseRisuChat`                                                                                  | Parsed text as usual, with `runVar` forced to `false` even if requested                            |

Plugin-private state remains writable: `pluginStorage` (including its `_…PluginStorage` host aliases), the object returned by `getLocalPluginStorage()`, `safeLocalStorage` and its aliases, and your own arguments through `setArgument` or `setArg("your-plugin::key", value)`.

The host checks all active contexts of the calling plugin instance at API entry. An overlapping writable hook of that same instance is also refused while a transform handler is in flight; target selection still follows the innermost context. A timed-out handler remains read-only until it settles. Exact attribution would require a call id in sandbox RPC.

Accepted exclusions: `runLLMModel` remains available and its transport can persist returned inlays; `postPluginChannelMessage` does not pass the context to its receiver; `loadPlugins` creates instances that do not inherit the old context. General networking (`nativeFetch` and legacy `risuFetch`) and permission-grant bookkeeping remain available. These rules constrain the host data setters, not all indirect effects. `installPlugin` only returns a list approved by the user; saving that list requires `setDatabase`, which is refused here.

## Text Replacers

Replace or modify message arrays:

```javascript
// Add replacer before sending to AI
await Risuai.addRisuReplacer("beforeRequest", async (messages, type) => {
  // Add system message
  return [{ role: "system", content: "You are a helpful assistant." }, ...messages];
});

// Add replacer after receiving from AI
await Risuai.addRisuReplacer("afterRequest", async (content, type) => {
  // Modify response text
  return content.toUpperCase();
});

// Remove replacer
await Risuai.removeRisuReplacer("beforeRequest", replacerFunction);
```

## TTS Hooks

Risuai's plugin API lets you intercept Text-to-Speech just before synthesis and just before playback.

### `Risuai.addTTSPreprocessor(func)`

Runs before TTS synthesis for every message, across every provider (including `webspeech`). The hook receives the text that is about to be spoken along with the active provider's name and the character id, and may return a replacement text or abort playback.

```javascript
//@name simple-tts-prefix
//@api 3.0

(async () => {
  await Risuai.addTTSPreprocessor(async (ctx) => {
    return { text: "[narrator] " + ctx.text };
  });
})();
```

### `Risuai.addTTSPostprocessor(func)`

Runs after the provider returns its audio, just before it is decoded and played. The hook receives the raw encoded bytes (mp3, wav, etc.) plus the MIME type. Return a replacement `{ audio, mimeType }` to swap the audio, `{ skip: true }` to suppress playback, or `undefined` / `void` to pass through unchanged.

Does **not** run for the `webspeech` provider (the browser synthesizes and plays internally, so there is no audio buffer to intercept) or the `vits` provider (uses its own playback path).

```javascript
//@name volume-normalize-tts
//@api 3.0

(async () => {
  await Risuai.addTTSPostprocessor(async (ctx) => {
    // Decode to PCM inside the plugin iframe.
    const audioCtx = new AudioContext();
    const decoded = await audioCtx.decodeAudioData(ctx.audio);
    // ... analyse peak amplitude, produce a normalised Float32Array,
    //     re-encode to wav bytes as `newBytes` ...
    return { audio: newBytes, mimeType: "audio/wav" };
  });
})();
```

### Pipeline semantics

- **Sequential.** Hooks run in registration order; each receives the previous hook's output.
- **Error isolation.** If a hook throws, its result is discarded and the next hook runs. TTS playback itself is not interrupted.
- **No enforced timeout.** Matches the trust model of `addRisuScriptHandler` and `addRisuReplacer`. A hook that hangs will stall TTS playback for that message. Plugins that call slow services (auxiliary LLMs, remote audio processors) should implement their own `AbortController` + timer for cancellation.
- **Short-circuit.** A hook that returns `{ skip: true }` stops the pipeline and aborts the TTS for that message. Later hooks are not called.
- **No permission prompt.** These hooks are in the same trust category as `addRisuScriptHandler`. They transform text or audio that the plugin could already transmit via `nativeFetch`.
- **Auto-cleanup.** Hooks registered by a plugin are removed automatically when the plugin unloads.

## Body Interceptors

Intercept and modify HTTP request bodies sent to LLM APIs (sensitive fields like API keys are stripped before your callback):

```javascript
const interceptor = await Risuai.registerBodyIntercepter(async (body, type) => {
  // Modify request body before it's sent
  body.temperature = 0.7;
  body.stream = true;
  return body;
});

// Returns null if user denies permission
if (interceptor) {
  console.log("Interceptor registered:", interceptor.id);

  // Later, unregister
  await Risuai.unregisterBodyIntercepter(interceptor.id);
}
```
