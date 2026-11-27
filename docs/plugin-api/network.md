# Network, Providers and MCP

Part of the [Risuai Plugin Development Guide](README.md).

## Network Requests

### nativeFetch

`Risuai.nativeFetch(url, options?)` uses the host's native fetch transport (the userscript transport when installed, otherwise browser fetch, subject to CORS). Only `method`, `headers`, `body`, and `signal` are honored; internal routing, logging, and interceptor options are unavailable. Omitted options or `{}` make a GET. HEAD and empty POST requests are supported, and DELETE/PATCH retain their bodies. GET and HEAD reject a non-null body.

Across the sandbox, headers must be a record or `[name, value][]` pairs. Bodies may be strings, ArrayBuffer, ArrayBufferView (typed arrays or DataView), or Blob (including File); `null` or `undefined` means no body. When no Content-Type is supplied, strings use `text/plain;charset=UTF-8` and Blob uses its nonempty `type`. `Headers`, `FormData`, `URLSearchParams`, and streams cannot cross the sandbox bridge. Pass `signal` from an AbortController to cancel.

The response body stays open on the host until your plugin reads it. Start reading it (`json()`, `text()`, `arrayBuffer()`, or the first `body.getReader().read()`) within 60 seconds of the response: a body nothing has read by then is cancelled, the host request ends, and a later read fails with `Unread plugin response expired`. Once reading has started, a slow stream is not cut off. If you do not need the body, call `response.body?.cancel()`. When the plugin is unloaded (disabled, updated, or removed), its open bodies are closed, its requests still waiting for a response are aborted if they were given a `signal`, and a response that arrives after the unload is discarded with its body cancelled.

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

## Custom AI Provider

Register a plugin as a custom AI provider that Risuai can use for generation:

```javascript
await Risuai.addProvider(
  "MyProvider",
  async (args, abortSignal) => {
    const response = await Risuai.nativeFetch("https://api.example.com/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        messages: args.prompt_chat,
        temperature: args.temperature / 100,
        max_tokens: args.max_tokens,
      }),
      signal: abortSignal,
    });

    if (!response.ok) {
      return { success: false, content: "Request failed" };
    }

    const data = await response.json();
    return {
      success: true,
      content: data.choices[0].message.content,
      // content can also be a ReadableStream<string> for streaming
    };
  },
  {
    tokenizer: "gpt-4", // optional: tokenizer to use for context counting
  },
);
```

**`ProviderArguments` fields:**

- `prompt_chat` — OpenAI-format message array
- `temperature`, `max_tokens`, `frequency_penalty`, `presence_penalty`
- `min_p`, `repetition_penalty`, `top_k`, `top_p`
- `mode` — generation mode string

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
  // getToolList — return available tools
  async () => [
    {
      name: "get_weather",
      description: "Gets current weather for a city",
      inputSchema: {
        type: "object",
        properties: {
          city: { type: "string", description: "City name" },
        },
        required: ["city"],
      },
    },
  ],
  // callTool — handle tool invocations
  async (toolName, content) => {
    if (toolName === "get_weather") {
      const weather = await fetchWeather(content.city);
      return [{ type: "text", text: weather }];
    }
    return [{ type: "text", text: "Unknown tool" }];
  },
);

// Later, unregister the MCP module
await Risuai.unregisterMCP("plugin:my-tools");
```

Both callbacks run with the invoking chat's plugin context: a server job's targets, or the tab request's captured chat and presets. Selection-dependent calls such as `getChar`, `setChar`, and `setDatabase` use those targets. The registration is removed automatically when the plugin unloads, unless another instance has replaced the same identifier.

**Tool call content types** (`MCPToolCallContent`):

- `{ type: 'text', text: string }` — plain text result
- `{ type: 'image' | 'audio', data: string, mimeType: string }` — base64 media
- `{ type: 'resource', resource: { uri, mimeType, text } }` — resource reference

## Fetch Logs

Access a log of recent LLM HTTP requests (requires `'fetchLogs'` permission):

```javascript
const granted = await Risuai.requestPluginPermission("fetchLogs");
if (!granted) {
  console.log("Permission denied");
  return;
}

const logs = await Risuai.getFetchLogs();
// logs is null if consent was not given
if (logs) {
  for (const entry of logs) {
    console.log(`[${new Date(entry.timestamp).toISOString()}] ${entry.url}`);
    console.log(`Status: ${entry.status}`);
  }
}
```
