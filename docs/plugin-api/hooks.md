# Hooks and Transforms

Part of the [Risuai Plugin Development Guide](README.md).

## Script Handlers

Use `addRisuScriptHandler(mode, handler)` to transform text. Each handler receives the previous result.
Return a string to replace it, including `""` to clear it, or return `null` or `undefined` to keep it.
Removal takes the same mode and function you registered. Registration requires the `replacer` permission. On denial it
registers nothing.

```javascript
const displayHandler = async (content) => {
  return content.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
};
await Risuai.addRisuScriptHandler("display", displayHandler);

// Add handler for user input
await Risuai.addRisuScriptHandler("input", async (content) => {
  // Process user input before sending
  return content.trim();
});

// Remove handler
await Risuai.removeRisuScriptHandler("display", displayHandler);
```

**Available modes:**

- `display` transforms text for rendering.
- `output` transforms the model reply. A server job runs it on completed text, including after streaming.
- `process` transforms prompt text and also runs when `parseRisuChat` requests the process pipeline.
- `input` transforms user input before it is appended during generation.

The server caches the results of `display` and `process` handlers. An entry is keyed by the input text, your plugin's
loaded script, and its current argument values, and is kept as first rendered across reloads, tabs and devices. It
refreshes on the message's Re-render or when the script or an argument value changes. Anything else your handler
reads, such as plugin storage, the clock, chat data or another plugin's settings, does not refresh it, so put a
preference that shapes the output in an argument.

### Read-only transform continuations

Handlers invoked by a tab-side `editdisplay` or `editprocess` transform cannot write durable character, chat, settings or asset data through the v3 data APIs. This includes display rendering and `parseRisuChat(text, { processRegex: true })`'s process handlers. Job-callback hooks dispatched during generation keep their normal write behavior.

The host logs refused writes with `console.warn` and lets the transform continue.

| API                                                                                              | Result while read-only                                              |
| ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------- |
| `setCharacter`, `setChar`, `setCharacterToIndex`, `setChatToIndex`                               | `undefined`                                                         |
| `setDatabase`, `setDatabaseLite`                                                                 | `undefined`. The host skips the entire call, including custom keys. |
| `changeColorScheme`, `setColorScheme`, `changeTextTheme`, `setCustomTextTheme`, `checkCharOrder` | `undefined`                                                         |
| `sendChat`                                                                                       | `false`                                                             |
| `saveAsset`                                                                                      | `""`                                                                |
| `createInlay`                                                                                    | `null`. The host skips the permission check and the write.          |
| `parseRisuChat`                                                                                  | Parsed text with `runVar` forced to `false`.                        |

Plugin storage remains writable, including `pluginStorage`, `getLocalPluginStorage()`, and `safeLocalStorage`.
Your own arguments remain writable through `setArgument` or `setArg("your-plugin::key", value)`. Legacy `getArg` and `setArg` are always restricted to the calling plugin's own keys; cross-plugin arguments warn and return `undefined`.

The host checks all active contexts of the calling plugin instance at API entry. An overlapping writable hook of
that instance is subject to the same write restrictions. Target selection still follows the innermost context.
A timed-out handler remains read-only until it settles.

`runLLMModel` remains available and its transport can persist returned inlays. General networking and permission
checks remain available. Plugin channel messages carry no transform context to the receiver, and reloading
starts fresh instances. The `installPlugin(plugins)` compatibility helper returns the new or changed API 3.0 entries the user confirms. Saving them requires
`setDatabase`, which is subject to the write restriction.

## Text Replacers

Replacers require `replacer` permission. The second argument is the request mode.
`beforeRequest` takes and returns a message array. `afterRequest` takes and returns text and runs on
buffered successes. A streamed response can reach it if the caller first buffers it. Standalone
`runLLMModel` calls skip both replacers.

```javascript
// Add replacer before sending to AI
const beforeRequest = async (messages, mode) => {
  // Add system message
  return [{ role: "system", content: "You are a helpful assistant." }, ...messages];
};
await Risuai.addRisuReplacer("beforeRequest", beforeRequest);

// Add replacer after receiving from AI
await Risuai.addRisuReplacer("afterRequest", async (content, mode) => {
  // Modify response text
  return content.toUpperCase();
});

// Remove replacer
await Risuai.removeRisuReplacer("beforeRequest", beforeRequest);
```

## Chat Output Listeners

`addRisuChatListener("output", callback)` requires `replacer` permission. It runs after the reply has been
processed and committed, including after streaming, Lua output triggers, and host output transforms.
Each listener is awaited in order and receives a fresh `{ char, chat, characterIndex, chatIndex, messageIndex }`
snapshot. `char` is the speaker. `characterIndex` is the chat owner's current index, and `messageIndex` is
`-1` if the output message was removed. A listener's exception is logged and later listeners still run.

```javascript
const logReply = ({ chat, messageIndex }) => {
  const message = chat.message[messageIndex];
  if (message) console.log(message.data);
};
await Risuai.addRisuChatListener("output", logReply);
// Later, stop listening:
await Risuai.removeRisuChatListener("output", logReply);
```

Use a [setter](data.md#character--chat-by-index) to persist changes. If work continues after the listener
returns, use stable IDs to resolve the same chat and message again before writing.

## TTS Hooks

Risuai's plugin API lets you intercept Text-to-Speech just before synthesis and just before playback.

### `Risuai.addTTSPreprocessor(func)`

Runs before synthesis, including for `webspeech`. The callback receives `{ text, ttsMode, characterId }`.
Return `{ text }` to replace the text, `{ skip: true }` to suppress playback, or `undefined` to keep it.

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

Runs on the buffered audio playback path. The callback receives `{ audio, mimeType, ttsMode, characterId }`,
with encoded audio in an `ArrayBuffer`. Return replacement `audio` and/or `mimeType`, `{ skip: true }`
to suppress playback, or `undefined` to keep the current values. `webspeech` and `vits` bypass this path.

```javascript
//@name filter-tts-playback
//@api 3.0

await Risuai.addTTSPostprocessor(({ audio }) => {
  if (audio.byteLength === 0) return { skip: true };
});
```

### Pipeline semantics

- **Sequential.** Each hook receives the previous hook's output, in registration order.
- **Error isolation.** If a hook throws, its result is discarded and the next hook runs. TTS playback itself is not interrupted.
- **60 seconds per hook.** The pipeline logs a timeout, discards the result, and continues. The callback itself
  can still be running, so manage cancellation for any network or audio work it starts.
- **Short-circuit.** A hook that returns `{ skip: true }` stops the pipeline and aborts the TTS for that message. Later hooks are not called.
- **Permission.** Registration requires `replacer`. On denial it registers nothing. TTS hooks register in the main
  instance.
- **Auto-cleanup.** Hooks registered by a plugin are removed automatically when the plugin unloads.

## Body Interceptors

Use `registerBodyIntercepter(callback)` on requests that opt into body interception. The callback receives
the request body and a request-type string. The host keeps the previous body if a callback throws or returns
a falsy value. Server-job requests refuse to pass a body containing a stored credential to the callback.
Registration requires `replacer` permission and resolves to `{ id }` or `null` on denial. Interceptors
receive no explicit chat context.

```javascript
const interceptor = await Risuai.registerBodyIntercepter(async (body, type) => {
  if (body && typeof body === "object" && !Array.isArray(body) && "temperature" in body) {
    return { ...body, temperature: 0.7 };
  }
  return body;
});

// Returns null if user denies permission
if (interceptor) {
  console.log("Interceptor registered:", interceptor.id);

  // Later, unregister
  await Risuai.unregisterBodyIntercepter(interceptor.id);
}
```
