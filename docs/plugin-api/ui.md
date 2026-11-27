# Plugin UI

Part of the [Risuai Plugin Development Guide](README.md).

## Using Your Iframe for Custom UI

Your plugin's iframe is hidden by default. You can show it to display custom interfaces:
Unlike `getRootDocument()`, your iframe's `document` is the standard DOM API without restrictions.

```javascript
// Build your UI in the iframe's document
async function showPluginUI() {
  // Access your iframe's document (standard DOM API)
  const myDoc = document;

  myDoc.body.innerHTML = `
    <div style="padding: 20px; background: #1e1e1e; color: white;">
      <h1>My Plugin Settings</h1>
      <button id="save-btn">Save</button>
      <button id="close-btn">Close</button>
    </div>
  `;

  // Add event listeners (standard DOM)
  myDoc.getElementById("save-btn").addEventListener("click", async () => {
    await saveSettings();
  });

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

## Registering UI Elements in Risuai

Add buttons and menu items to Risuai's interface:

### Settings Menu Item

```javascript
await Risuai.registerSetting(
  "My Plugin Settings",
  async () => {
    // Called when user clicks the menu item
    await Risuai.showContainer("fullscreen");
  },
  '<svg width="24" height="24">...</svg>', // Optional icon
  "html", // Icon type: 'html', 'img', or 'none'
);
```

### Floating Action Button

```javascript
await Risuai.registerButton(
  {
    name: "Quick Action",
    icon: "https://example.com/icon.png", // Optional icon URL
    iconType: "img", // Icon type: 'html', 'img', or 'none'
    location: "action", //you can also use 'chat' or 'hamburger' for chat or hamburger menu
  },
  async () => {
    // Called when user clicks the button
    const char = await Risuai.getCharacter();
    await console.log(`Current character: ${char.name}`);
  },
);
```

**Icon Types:**

- `'html'` - Raw HTML (SVG, emoji, etc.)
- `'img'` - Image URL
- `'none'` - No icon (text only)

## Unregistering UI Elements

Both `registerSetting` and `registerButton` return a `UIPartResponse` with an `id`. Use `unregisterUIPart` to remove a registered element:

```javascript
const btn = await Risuai.registerButton(
  {
    name: "My Button",
    icon: "🔥",
    iconType: "html",
    location: "action",
  },
  async () => {
    /* ... */
  },
);

// Later, remove it
await Risuai.unregisterUIPart(btn.id);
```

## Chat Panel

`setChatPanel` shows a block of HTML under the chat. The HTML is sanitized; `null` or an empty string removes the
panel, and a second call with the same `id` replaces it:

```javascript
await Risuai.setChatPanel("<p>Status: ready</p>", { id: "status" });
await Risuai.setChatPanel(null, { id: "status" });
```

The panel is part of the main document, so the rules of a `<style>` element in it (an SVG one too) apply to the whole
app. HTML that carries one asks the user for the `'globalStyle'` permission first. If the user declines, the panel is
still shown, without its `<style>` elements. A panel styled with inline `style` attributes needs no permission.

A panel is confined to its own box: `className` is applied to a wrapper inside the panel, and positioned content
(`position: fixed` or `absolute`, a high `z-index`) stays inside the panel and is clipped at its edge. Content that
must overflow the panel, such as a dropdown, belongs in the plugin's own iframe (`showContainer`), not in a chat panel.
