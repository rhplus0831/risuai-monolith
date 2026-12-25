# Architecture and Core Concepts

Part of the [Risuai Plugin Development Guide](README.md).

## The Iframe Sandbox

Each loaded plugin instance runs in a separate sandboxed iframe without same-origin access to the app. Use the iframe's
`document` for your own UI. For main-document access, request a restricted `SafeDocument` wrapper through
`getRootDocument()`. It resolves to `null` when the user denies `mainDom` or the caller is a chat instance.
See [DOM access](dom.md#accessing-the-main-document) and [chat instances](lifecycle.md#chat-instances).

The iframe's content security policy blocks direct network connections such as `fetch` and WebSocket. Use
[`Risuai.nativeFetch()`](network.md#nativefetch) for HTTP requests through the host.

The iframe loads pictures, sounds, fonts and styles only from `data:` and `blob:` addresses, the app's own assets and
the servers the user allowed for your script. Fonts and font styles also load from a few well-known font servers such
as `fonts.googleapis.com`. A file from another server stays blocked and asks the user for that server, for at most five
servers per page load. The policy is fixed when the iframe is made: after a Yes, plugins restart once no plugin window
is open, and the file loads the next time your window opens. A file that its server redirects elsewhere stays blocked.
A file in an `<iframe>` inside your own loads from allowed servers too, but it does not ask for others.
To show a picture at once, fetch it and use a `blob:` address:

```javascript
const response = await Risuai.nativeFetch("https://cdn.example.com/picture.png");
image.src = URL.createObjectURL(await response.blob());
```

The same rule holds for code you `import()` from a web address. A `<script src>` element never runs. An import from a new
server fails at the first start while the user is asked, and works when the plugins restart after a Yes. Put a library
into your script if the plugin cannot start without it, or catch the error:

```javascript
const chart = await import("https://cdn.example.com/chart.js").catch(() => null);
```

Keep the iframe on its own document. The host ends the plugin when another document loads there, for example after
`location.href = url`, `location.reload()`, `document.open()` with `document.close()`, or a plain link to a website.

## The Guest API

`Risuai` and `risuai` are aliases. Host methods and methods on host wrappers return promises, including legacy methods
such as `getArg` and `setArg`. The version properties are available as values.

```javascript
console.log(Risuai.apiVersion); // "3.0"
console.log(Risuai.apiVersionCompatibleWith); // ["3.0"]

const character = await Risuai.getCharacter();
if (character) {
  console.log(character.name);
}
```

The bridge copies serializable values such as character records. A snapshot can be edited locally and passed to a
setter to persist a change. Host objects such as `SafeElement` are remote wrappers. Call their methods with
`await`. Pass callbacks and wrappers as individual arguments. Callbacks or wrappers nested inside ordinary arrays
or objects cannot cross the bridge.

The iframe's own DOM methods and `console.log()` use the standard browser APIs. The legacy `Risuai.log(message)`
method writes to the host console with a plugin-name prefix.
