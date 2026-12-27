# Network, Providers and MCP

Part of the [Risuai Plugin Development Guide](README.md).

## Network Requests

The iframe blocks direct network connections. Both host fetch APIs reject invalid URLs and requests to
`risuai.xyz`, `risuai.net`, `sionyw.com`, and their subdomains. They ask the user once for each server. The answer also
covers the [files your iframe loads](architecture.md#the-iframe-sandbox) from that server, those in your chat panels
and icons, and those you add to [`customCSS` or `guiHTML`](data.md#database-access).

### nativeFetch

`Risuai.nativeFetch(url, options?)` uses the host's native fetch transport (the userscript transport when installed, otherwise browser fetch, subject to CORS). Only `method`, `headers`, `body`, and `signal` are honored; internal routing, logging, and interceptor options are unavailable. Omitted options or `{}` make a GET. HEAD and empty POST requests are supported, and DELETE/PATCH retain their bodies. GET and HEAD reject a non-null body.

Across the sandbox, headers must be a record or `[name, value][]` pairs. Bodies may be strings, ArrayBuffer, ArrayBufferView (typed arrays or DataView), or Blob (including File); `null` or `undefined` means no body. When no Content-Type is supplied, strings use `text/plain;charset=UTF-8` and Blob uses its nonempty `type`. `Headers`, `FormData`, `URLSearchParams`, and streams cannot cross the sandbox bridge. Pass `signal` from an AbortController to cancel.

The bridge reconstructs a `Response` with its status, status text, headers, and streamed body. Start reading it
(`json()`, `text()`, `arrayBuffer()`, or the first `body.getReader().read()`) within 60 seconds. If the body
expires, a later read fails with `Unread plugin response expired`. Starting the first read clears that deadline.
Call `await response.body?.cancel()` if you are discarding the body. Unloading the instance aborts pending
`nativeFetch` requests, including calls made without a guest signal, and closes open streams.
Once the unload begins, new `nativeFetch` and `risuFetch` calls reject, even from your own `onUnload` callbacks.

`saveSecretHeader(key, value)` is a compatibility stub that logs a warning and stores nothing. Set request
headers directly in `nativeFetch` options.

For example, send JSON:

```javascript
const response = await Risuai.nativeFetch("https://api.example.com/data", {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    Authorization: `Bearer ${await Risuai.getArgument("api_key")}`,
  },
  body: JSON.stringify({ query: "hello" }),
});

const data = await response.json();
console.log(`Received: ${JSON.stringify(data)}`);
```

A GET needs no options:

```javascript
const response = await Risuai.nativeFetch("https://api.example.com/data");
const data = await response.json();
```

### risuFetch

The deprecated `risuFetch(url, options?)` uses the host's buffered fetch routing and defaults to POST.
It resolves to `{ ok, data, headers, status }` and uses `abortSignal` for cancellation.

## Custom AI Provider

Register a plugin as a custom AI provider that Risuai can use for generation. The model ID is
`pluginmodel:::<name>`. Registering the same name replaces the callback and options. Each invocation checks
`provider` permission before calling the plugin and passes an optional cancellation signal.

```javascript
await Risuai.addProvider("MyProvider", async (args, abortSignal) => {
  const response = await Risuai.nativeFetch("https://api.example.com/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      messages: args.prompt_chat,
      temperature: args.temperature,
      max_tokens: args.max_tokens,
    }),
    signal: abortSignal,
  });

  if (!response.ok) {
    await response.body?.cancel();
    return { success: false, content: "Request failed" };
  }

  const data = await response.json();
  return {
    success: true,
    content: data.choices[0].message.content,
    // content can also be a ReadableStream<string> for streaming
  };
});
```

**`ProviderArguments` fields:**

- `prompt_chat` — OpenAI-format message array
- `temperature`, `max_tokens`, `frequency_penalty`, `presence_penalty`
- `min_p`, `repetition_penalty`, `top_k`, `top_p`
- `mode` — always `"v3"` in this callback

**`ProviderResponse` fields:**

- `success` — `false` reports a failure; `content` is then shown as the error message
- `content` — generated text, or a `ReadableStream<string>` for streaming
- `noRetry` — optional; set to `true` on a failed response (`success: false`) to skip request retries when retrying cannot fix the error (both tab-direct requests and server-job callbacks honor it)

`temperature` is already scaled for the provider. A successful streaming provider returns a
`ReadableStream<string>` of text chunks, which Risuai appends to build the reply. For server jobs, the
total text limit is 4,194,304 UTF-16 code units for both streamed and buffered replies.

`options.tokenizer` supplies a tokenizer name to legacy plugin token counting. The optional
`tokenizerFunc` is accepted for compatibility. The iframe omits it when sending the provider options to
the host. Counts that select the legacy `custom` tokenizer use `cl100k_base` without invoking the callback.
The host also accepts an `options.model` descriptor and uses its
`name`, `shortName`, `fullName`, `internalID`, `flags`, `parameters`, and `tokenizer` fields when supplied.

## Model Requests and Chat Sends

`runLLMModel({ messages, mode, staticModel?, allowPlugins?, abortSignal? })` makes a standalone model request without
appending to the chat. Use a mode of `model`, `submodel`, `memory`, `emotion`, `otherAx`, or `translate`.
`staticModel` overrides model selection. Pass an optional `AbortSignal` as `abortSignal` to cancel an in-flight
request; unloading the plugin instance also cancels it. The result has `type` and `result` fields. Success and failure carry
strings, `streaming` carries a stream of cumulative response snapshots, and `multiline` carries role/text pairs.
The call skips the before/after request replacers. Plugin-format models require `allowPlugins: true`. When opting
in, keep provider calls from routing back to themselves.

A message can carry files in `multimodals`, such as `[{ type: "image", base64: "data:image/png;base64,..." }]`. They must
be data. `runLLMModel` rejects a message with a web address there, and a request leaves out an address that a replacer adds.

`sendChat(message)` runs the normal chat send for the hook's chat, the instance's fixed chat, or the selected
chat, in that order. An empty string sends without appending a user message. The promise resolves to a boolean.
Denied `sendChat` permission or a refused, failed, or stopped send can return `false`. The call rejects if the
target chat is busy, any job callback is running in this tab, or the main model ID starts with `pluginmodel:::`.

## Embeddings and Similarity Search

`similaritySearchScored(query, documents)` and `createEmbeddingIndex()` run vector similarity search using the user's
configured embedding model and custom URL (no model or URL overrides are exposed). Embeddings share a cache with the
app's other embedding features. Both APIs require the `embedding` permission (reconfirmed every 3 days); denial or
unload returns `[]` or `null` (and `EmbeddingIndex.addText` becomes a no-op). Non-string queries or non-string document
arrays throw an `Error`.

- `similaritySearchScored(query, documents)` performs a one-shot search (duplicates in `documents` are indexed once).
  Documents are not kept between calls, though cached embeddings are reused.
- `createEmbeddingIndex()` returns an `EmbeddingIndex` with `addText(texts)` and `similaritySearchScored(query)`. Each
  method rechecks `embedding` permission on every call. Texts already in the index and duplicates within `texts` are
  skipped.

## MCP Integration

Register a custom [Model Context Protocol](https://modelcontextprotocol.io/) module to expose tools the AI can call:

```javascript
await Risuai.registerMCP(
  {
    identifier: "plugin:my-tools", // must start with 'plugin:'
    name: "My Tools",
    version: "1.0.0",
    description: "Custom tools provided by my plugin",
  },
  // Return the tools this module exposes
  async () => [
    {
      name: "greet",
      description: "Greets someone by name",
      inputSchema: {
        type: "object",
        properties: {
          name: { type: "string" },
        },
        required: ["name"],
      },
    },
  ],
  async (toolName, content) => {
    if (toolName === "greet" && typeof content?.name === "string") {
      return [{ type: "text", text: `Hello, ${content.name}!` }];
    }
    return [{ type: "text", text: "Expected greet with a name." }];
  },
);
```

Both callbacks run in the main instance with the invoking chat's context when there is one.
Call `unregisterMCP("plugin:my-tools")` to remove the module. Unloading removes the registration if it
still belongs to that instance.

**Tool call content types** (`MCPToolCallContent`):

- `{ type: 'text', text: string }` — plain text result
- `{ type: 'image' | 'audio', data: string, mimeType: string }` — base64 media
- `{ type: 'resource', resource: { uri, mimeType, text } }` — embedded resource text
- `{ type: 'resource_link', uri: string, name: string, mimeType?: string }` — link to a named resource

## Fetch Logs

Access this tab's recent logged requests with `getFetchLogs()`. It requires `fetchLogs` and resolves to
`null` on denial. Entries expose `url` (origin and pathname only), `body`, `status`, and `response`.
If a logged URL cannot be parsed as an absolute URL, the entry keeps its other fields and `url` is
an empty string. A request without a body can have `body` set to `undefined`. Streaming entries
can contain a placeholder response.

```javascript
const logs = await Risuai.getFetchLogs();
for (const entry of logs ?? []) {
  console.log(entry.url, entry.status ?? "Status unavailable");
}
```
