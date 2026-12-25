# Plugin UI

Part of the [Risuai Plugin Development Guide](README.md).

## Using Your Iframe for Custom UI

The main plugin iframe starts hidden. Use its standard `document` API to build your UI, then call
`showContainer("fullscreen")` to display it. In a [chat instance](lifecycle.md#chat-instances),
the container and UI registration calls have no visible effect.

```javascript
// Build your UI in the iframe's document
async function showPluginUI() {
  // Access your iframe's document (standard DOM API)
  const myDoc = document;

  myDoc.body.innerHTML = `
    <div style="padding: 20px; background: #1e1e1e; color: white;">
      <h1>My Plugin Settings</h1>
      <button id="close-btn">Close</button>
    </div>
  `;

  // Add event listeners (standard DOM)
  myDoc.getElementById("close-btn").addEventListener("click", async () => {
    await Risuai.hideContainer();
  });

  // Show the iframe in fullscreen
  await Risuai.showContainer("fullscreen");
}
```

When shown in fullscreen mode, your iframe:

- Is moved to `document.body`
- Positioned fixed at (0, 0)
- Sized to 100% width and height
- Has z-index of 1000
- Border removed

Pictures, fonts and styles from another server need the user's permission. See
[the iframe sandbox](architecture.md#the-iframe-sandbox).

The host dialog helpers `alert(message)` and `alertError(message)` open messages in the app.
`alertConfirm(message)` resolves to the user's boolean answer. In a chat instance, messages go to the
console and confirmations resolve to `false`.

## Registering UI Elements in Risuai

Add buttons and menu items to Risuai's interface:

### Settings Menu Item

`registerSetting(name, callback, icon?, iconType?, id?)` defaults to no icon.
Reusing an ID replaces that setting in its current position.

```javascript
await Risuai.registerSetting(
  "My Plugin Settings",
  async () => {
    // Called when user clicks the menu item
    await Risuai.showContainer("fullscreen");
  },
  "⚙️",
  "html",
  "my-plugin:settings",
);
```

### Floating Action Button

`registerButton({ name, icon, iconType, location?, id? }, callback)` requires a string `icon`.
Use `icon: ""` with `iconType: "none"` for a button without an icon. Locations are `action` (the default),
`chat`, and `hamburger`. Reusing a button ID replaces it in its existing location and position.

```javascript
await Risuai.registerButton(
  {
    name: "Quick Action",
    icon: "🛈",
    iconType: "html",
    location: "action",
  },
  async () => {
    // Called when user clicks the button
    const char = await Risuai.getCharacter();
    if (char) console.log(`Current character: ${char.name}`);
  },
);
```

- `html` renders sanitized markup or text. The sanitizer removes tags such as `script`, `style`,
  and `iframe`, plus styling and event attributes.
- `img` accepts absolute HTTP, HTTPS, data, and blob URLs.
- `none` hides the icon.

A picture from another server needs the user's permission for that server. The button or menu item shows at once,
without its icon until the user says Yes. A `data:` address needs no permission.

## Unregistering UI Elements

`registerSetting`, `registerButton`, and `setChatPanel` return a `UIPartResponse` with an `id`. Use
`unregisterUIPart(id)` to remove a registered part. IDs are shared across plugins. Prefix explicit IDs
with your plugin name. Settings and buttons get a generated ID when you omit it.

```javascript
const btn = await Risuai.registerButton(
  {
    name: "My Button",
    icon: "🔥",
    iconType: "html",
    location: "action",
  },
  () => console.log("Button clicked"),
);

// Later, remove it
await Risuai.unregisterUIPart(btn.id);
```

## Chat Panel

`setChatPanel(content, { id?, className? } = {})` shows sanitized HTML under the chat. The default ID is
`<plugin name>:default`. Pass `null` or an empty string to remove it. The latest call for a panel ID wins,
including when an earlier call is waiting for permission.

```javascript
await Risuai.setChatPanel("<p>Status: ready</p>", { id: "my-plugin:status" });
// Later, remove the panel:
await Risuai.setChatPanel(null, { id: "my-plugin:status" });
```

The panel is part of the main document, so the rules of a `<style>` element in it (an SVG one too) apply to the whole
app. HTML that carries one asks the user for the `'globalStyle'` permission first. If the user declines, the panel is
still shown, without its `<style>` elements. A panel styled with inline `style` attributes needs no permission.

Pictures and other files from another server, those in its styles included, need the user's permission for that server.
The panel shows at once, with a box that names the server in place of the picture. After a Yes the host draws the panel
again, so elements that the plugin found in it before are gone. A few font servers need no permission.

A panel is confined to its own box: `className` is applied to a wrapper inside the panel, and positioned content
(`position: fixed` or `absolute`, a high `z-index`) stays inside the panel and is clipped at its edge. Content that
must overflow the panel, such as a dropdown, can use the plugin iframe via `showContainer`.
