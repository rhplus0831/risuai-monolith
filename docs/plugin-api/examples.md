# Examples

Part of the [Risuai Plugin Development Guide](README.md).

## Example 1: Simple Settings Panel

```javascript
//@name settings_example
//@display-name Settings Example
//@api 3.0
//@arg theme string Color theme (light/dark)

(async () => {
  try {
    // Register settings button
    await Risuai.registerSetting(
      "Theme Settings",
      async () => {
        document.body.innerHTML = `
          <div style="padding: 20px; background: #2d2d2d; color: white; font-family: sans-serif;">
            <h1>Theme Settings</h1>
            <p>Current theme: <strong id="current-theme"></strong></p>
            <button id="light-btn">Light Theme</button>
            <button id="dark-btn">Dark Theme</button>
            <button id="close-btn">Close</button>
          </div>
        `;

        const currentTheme = document.getElementById("current-theme");
        currentTheme.textContent = (await Risuai.getArgument("theme")) || "System default";

        async function selectTheme(theme) {
          await Risuai.setArgument("theme", theme);
          await Risuai.changeColorScheme(theme);
          currentTheme.textContent = theme;
        }

        document.getElementById("light-btn").addEventListener("click", () => selectTheme("light"));
        document.getElementById("dark-btn").addEventListener("click", () => selectTheme("dark"));

        document.getElementById("close-btn").addEventListener("click", async () => {
          await Risuai.hideContainer();
        });

        await Risuai.showContainer("fullscreen");
      },
      "⚙️",
      "html",
    );

    console.log("Settings panel registered");
  } catch (error) {
    console.log(`Error: ${error.message}`);
  }
})();
```

## Example 2: Character Info Display

```javascript
//@name char_info
//@display-name Character Info Display
//@api 3.0

(async () => {
  try {
    let infoBox;
    await Risuai.onUnload(() => infoBox?.remove());

    await Risuai.registerButton(
      {
        name: "Show Character Info",
        icon: "🛈",
        iconType: "html",
        location: "action",
      },
      async () => {
        const char = await Risuai.getCharacter();
        if (!char) return;

        const rootDoc = await Risuai.getRootDocument();
        const body = await rootDoc?.querySelector("body");
        if (!body) return;

        await infoBox?.remove();
        infoBox = await rootDoc.createElement("div");
        await infoBox.setStyle("position", "fixed");
        await infoBox.setStyle("top", "50%");
        await infoBox.setStyle("left", "50%");
        await infoBox.setStyle("transform", "translate(-50%, -50%)");
        await infoBox.setStyle("background", "white");
        await infoBox.setStyle("padding", "20px");
        await infoBox.setStyle("border", "2px solid black");
        await infoBox.setStyle("zIndex", "9999");

        const title = await rootDoc.createElement("h2");
        await title.setTextContent(char.name);
        await infoBox.appendChild(title);

        const description = await rootDoc.createElement("p");
        await description.setTextContent(char.description || "No description");
        await infoBox.appendChild(description);

        const closeBtn = await rootDoc.createElement("button");
        await closeBtn.setTextContent("Close");
        const panel = infoBox;
        await closeBtn.addEventListener("click", () => panel.remove(), { once: true });
        await infoBox.appendChild(closeBtn);
        await body.appendChild(infoBox);
      },
    );
    console.log("Character info button registered");
  } catch (error) {
    console.log(`Error: ${error.message}`);
  }
})();
```

## Example 3: DOM Manipulation & Mutation Observer

```javascript
//@name dom_monitor
//@display-name DOM Monitor
//@api 3.0

(async () => {
  try {
    const rootDoc = await Risuai.getRootDocument();
    const body = await rootDoc?.querySelector("body");
    if (!body) return;

    // Add a status indicator
    const indicator = await rootDoc.createElement("div");
    // Mark the indicator before inserting it so its own mutations can be ignored
    await indicator.setAttribute("x-dom-monitor", "indicator");
    await indicator.setStyle("position", "fixed");
    await indicator.setStyle("bottom", "10px");
    await indicator.setStyle("right", "10px");
    await indicator.setStyle("padding", "10px");
    await indicator.setStyle("background", "#4CAF50");
    await indicator.setStyle("color", "white");
    await indicator.setStyle("borderRadius", "5px");
    await indicator.setTextContent("Plugin Active");

    await body.appendChild(indicator);
    await Risuai.onUnload(() => indicator.remove());

    // Monitor DOM changes
    let changeCount = 0;
    const isIndicator = async (node) => (await node.getAttribute("x-dom-monitor")) === "indicator";
    const observer = await Risuai.createMutationObserver(async (mutations) => {
      let counted = 0;
      for (const mutation of await Risuai.unwarpSafeArray(mutations)) {
        // Updating the indicator's text also produces a mutation
        const target = await mutation.getTarget();
        if (await isIndicator(target)) continue;

        const addedNodes = await Risuai.unwarpSafeArray(await mutation.getAddedNodes());
        const removedNodes = await Risuai.unwarpSafeArray(await mutation.getRemovedNodes());
        const changedNodes = [...addedNodes, ...removedNodes];

        // Ignore records that only add or remove the indicator, but count mixed changes
        let indicatorOnly = changedNodes.length > 0;
        for (const node of changedNodes) {
          if (!(await isIndicator(node))) {
            indicatorOnly = false;
            break;
          }
        }
        if (indicatorOnly) continue;

        counted++;
      }
      if (counted === 0) return;
      changeCount += counted;
      await indicator.setTextContent(`Changes: ${changeCount}`);
    });

    await observer.observe(body, {
      childList: true,
      subtree: true,
    });

    console.log("DOM monitoring started");
  } catch (error) {
    console.log(`Error: ${error.message}`);
  }
})();
```

## Example 4: Text Processing

```javascript
//@name markdown_processor
//@display-name Markdown Processor
//@api 3.0

(async () => {
  try {
    // Process AI output to convert markdown-style bold
    await Risuai.addRisuScriptHandler("output", async (content) => {
      // **bold** <strong>bold</strong>
      content = content.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");

      // *italic* <em>italic</em>
      content = content.replace(/\*(.+?)\*/g, "<em>$1</em>");

      return content;
    });

    // Record when the input handler last ran
    await Risuai.addRisuScriptHandler("input", async (content) => {
      const timestamp = new Date().toLocaleTimeString();
      await Risuai.pluginStorage.setItem("last_input_time", timestamp);

      return content;
    });

    console.log("Markdown processor registered");
  } catch (error) {
    console.log(`Error: ${error.message}`);
  }
})();
```
