# Assets, Theming and Utilities

Part of the [Risuai Plugin Development Guide](README.md).

## Asset Management

`readImage(path)` reads bytes from an asset filename, with an optional `assets/` prefix. Pass a filename
without path separators after that prefix. `saveAsset(data)` takes a `Uint8Array` and resolves to an
`assets/<id>.png` path. Use PNG bytes for the saved PNG asset.

```javascript
async function copyPng(path) {
  const bytes = await Risuai.readImage(path);
  if (!bytes) return "";
  return await Risuai.saveAsset(bytes);
}
```

In a read-only transform continuation, `saveAsset` warns and resolves to `""` without writing. Check for a nonempty path before using it.

### Inlay Assets (user-attached images / audio / video)

Raw chat text can contain `{{inlayed::<uuid>}}` placeholders for inline media, including user attachments.
`readInlay(id)` requires `inlay` permission and returns `null` if access is denied or the asset is missing.

```javascript
async function readAttachedImage(messageText) {
  const match = messageText.match(/\{\{inlayed::([a-f0-9-]+)\}\}/i);
  if (!match) return null;
  const inlay = await Risuai.readInlay(match[1]);
  return inlay?.type === "image" ? inlay.data : null;
}
```

The result includes `name`, `ext`, `type`, `data`, and dimensions when available. For `image`, `video`, and
`audio`, `data` is a base64 data URL. For `signature`, it is the stored signature text. `InlayAssetForPlugin`
also includes `created` in milliseconds since the Unix epoch when a creation time was recorded.

### Creating an image inlay

`createInlay(data, options)` accepts a nonempty `Uint8Array` or a complete `data:image/<format>;base64,...` URL
for JPEG, PNG, GIF, WebP, AVIF, or BMP. The decoded input may be up to 32 MiB. The host decodes the image and
stores it using the configured inlay image format (PNG by default) at most 1024 × 1024 total pixels. The optional `options.name` labels the inlay in the
explorer and defaults to the inlay ID. Use a string of at most 200 UTF-16 code units. For a remote image,
fetch it with `nativeFetch` and pass the bytes. Pass a copy if you need to keep the `Uint8Array` after the call,
since the sandbox transfers its buffer to the host.

The call returns the inlay ID. It returns `null` on denial of the periodic `inlay` permission or when called
from a [read-only transform continuation](hooks.md#read-only-transform-continuations). Invalid inputs and
failed image decoding, encoding, or storage reject the promise.

The server deletes an inlay that nothing names, by default after seven days. Keep its marker in text saved on the
server, such as a message, or its ID in `pluginStorage`, `getLocalPluginStorage()`, or a chat variable. The ID alone
does not protect the inlay elsewhere, such as in a message or a plugin argument. The server does not see
`safeLocalStorage`.

```javascript
async function createImageMarker(imageBytes) {
  const id = await Risuai.createInlay(imageBytes, { name: "generated.png" });
  return id === null ? null : `{{inlay::${id}}}`;
}
```

## Theming

### Color Scheme

Available presets are `default`, `dark`, `light`, `cherry`, `galaxy`, `nature`, `ocean`, `aurora`, `twilight`,
`realblack`, `monokai-light`, `monokai-black`, `sky-light`, `sage-light`, `lavender-light`, `slate-light`,
and `lite`. Use `"custom"` to select the saved custom scheme. Unknown names leave the scheme unchanged.
`setColorScheme` requires all the fields shown below, with `type` set to `"light"` or `"dark"`.

```javascript
// Switch to a preset color scheme
await Risuai.changeColorScheme("dark");

// Get the current scheme name and values
const { name, scheme } = await Risuai.getColorScheme();
console.log(name); // e.g., 'dark'
console.log(scheme.bgcolor);

// Apply a fully custom color scheme
await Risuai.setColorScheme({
  bgcolor: "#1a1a2e",
  darkbg: "#16213e",
  borderc: "#0f3460",
  selected: "#e94560",
  draculared: "#e94560",
  textcolor: "#ffffff",
  textcolor2: "#a8a8b3",
  darkBorderc: "#0a2040",
  darkbutton: "#0f3460",
  type: "dark",
});
```

### Text Theme

Use `changeTextTheme` with `"standard"` or `"highcontrast"`. An unknown name rejects.
`setCustomTextTheme` requires all six color strings and selects the custom theme.
Like `setColorScheme`, it throws for a color that can load a file (`url()`, `image-set()`, `src()`) or has a backslash.
The theme setters are subject to the [read-only transform restrictions](hooks.md#read-only-transform-continuations).

```javascript
// Switch to a preset text theme: 'standard' | 'highcontrast'
await Risuai.changeTextTheme("highcontrast");

// Get current theme
const { name, customTheme } = await Risuai.getTextTheme();

// Apply a custom text theme
await Risuai.setCustomTextTheme({
  FontColorStandard: "#ffffff",
  FontColorBold: "#ffdd57",
  FontColorItalic: "#aabbff",
  FontColorItalicBold: "#ffaaff",
  FontColorQuote1: "#88ffaa",
  FontColorQuote2: "#ffaa88",
});
```

## Utilities

### Runtime Information

```javascript
const info = await Risuai.getRuntimeInfo();
console.log(info.apiVersion); // e.g., '3.0'
console.log(info.platform); // "node"
console.log(info.saveMethod); // "local"
```

### Unwrap SafeClassArray

Convert any `SafeClassArray<T>` to a plain JavaScript array:

```javascript
const array = await Risuai.unwarpSafeArray(safeArray);
```

### Character Order

`checkCharOrder()` repairs the sidebar's character order. It is subject to the read-only transform restrictions.

### Translation Cache

Search or retrieve entries from the LLM translation cache. Both read the entries of the current translation context: the selected chat's translator preset (else the global one), the languages, and the selected character's translator note. Both require the `db` permission.

```javascript
// Search by partial key
const results = await Risuai.searchTranslationCache("hello");
for (const { key, value } of results) {
  console.log(`${key} => ${value}`);
}

// Exact key lookup
const translation = await Risuai.getTranslationCache("hello world");
if (translation) {
  console.log("Cached:", translation);
}
```
