# Assets, Theming and Utilities

Part of the [Risuai Plugin Development Guide](README.md).

## Asset Management

```javascript
// Read image assets
const imageData = await Risuai.readImage("asset-id");

// Save assets
const savedPath = await Risuai.saveAsset(assetData);
```

In a read-only transform continuation, `saveAsset` warns and resolves to `""` without writing. Check for a nonempty path before using it.

### Inlay Assets (user-attached images / audio / video)

Inlay assets are files the **user attaches** to a chat message (e.g. drag-and-dropped images). Raw message text contains a placeholder of the form `{{inlayed::<uuid>}}` referencing the asset.

```javascript
// In a custom provider handler, recover the user-attached image:
const charIdx = await Risuai.getCurrentCharacterIndex();
const chatIdx = await Risuai.getCurrentChatIndex();
const chat = await Risuai.getChatFromIndex(charIdx, chatIdx);
const lastMsg = chat.message[chat.message.length - 1];

const m = lastMsg.data.match(/\{\{inlayed::([a-f0-9-]+)\}\}/i);
if (m) {
  const inlay = await Risuai.readInlay(m[1]);
  // inlay.data === "data:image/png;base64,iVBORw0..."
  // inlay.ext  === "png"
  // inlay.type === "image"
  // ... forward to external multi-modal API (Anthropic / OpenAI / etc.)
}
```

`readInlay(id)` returns `null` if no asset exists for the given UUID. Supported `type` values: `'image' | 'video' | 'audio' | 'signature'`.

## Theming

### Color Scheme

Change the application color scheme at runtime:

```javascript
// Switch to a preset color scheme
// Available presets: 'default', 'dark', 'light', 'cherry', 'galaxy',
//                   'nature', 'realblack', 'monokai-light', 'monokai-black'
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

Control chat text colors:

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
console.log(info.platform); // always 'node' ('web' was returned by the removed standalone browser build)
console.log(info.saveMethod); // always 'local' ('account' was returned before Risu Account sync was removed)
```

### Unwrap SafeClassArray

Convert any `SafeClassArray<T>` to a plain JavaScript array:

```javascript
const array = await Risuai.unwarpSafeArray(safeArray);
```

### Translation Cache

Search or retrieve entries from the LLM translation cache. Both read the entries of the current translation context: the selected chat's translator preset (else the global one), the languages, and the selected character's translator note.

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
