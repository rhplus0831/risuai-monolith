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
        const theme = await Risuai.getArgument("theme");

        document.body.innerHTML = `
          <div style="padding: 20px; background: #2d2d2d; color: white; font-family: sans-serif;">
            <h1>Theme Settings</h1>
            <p>Current theme: <strong>${theme}</strong></p>
            <button id="light-btn">Light Theme</button>
            <button id="dark-btn">Dark Theme</button>
            <button id="close-btn">Close</button>
          </div>
        `;

        document.getElementById("light-btn").addEventListener("click", async () => {
          await Risuai.setArgument("theme", "light");
          console.log("Theme set to light");
        });

        document.getElementById("dark-btn").addEventListener("click", async () => {
          await Risuai.setArgument("theme", "dark");
          console.log("Theme set to dark");
        });

        document.getElementById("close-btn").addEventListener("click", async () => {
          await Risuai.hideContainer();
        });

        await Risuai.showContainer("fullscreen");
      },
      "https://example.com/icon_src_here.png",
      "img",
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
    await Risuai.registerButton(
      {
        name: "Show Character Info",
        icon: "🛈",
        iconType: "html",
        location: "action",
      },
      async () => {
        const char = await Risuai.getCharacter();

        const rootDoc = await Risuai.getRootDocument();
        const body = await rootDoc.querySelector("body");

        const infoBox = await rootDoc.createElement("div");
        await infoBox.setStyle("position", "fixed");
        await infoBox.setStyle("top", "50%");
        await infoBox.setStyle("left", "50%");
        await infoBox.setStyle("transform", "translate(-50%, -50%)");
        await infoBox.setStyle("background", "white");
        await infoBox.setStyle("padding", "20px");
        await infoBox.setStyle("border", "2px solid black");
        await infoBox.setStyle("zIndex", "9999");

        await infoBox.setInnerHTML(`
          <h2>${char.name}</h2>
          <p><strong>Description:</strong> ${char.description || "No description"}</p>
          <button id="close-info">Close</button>
        `);

        await body.appendChild(infoBox);

        const closeBtn = await infoBox.querySelector("#close-info");
        if (closeBtn) {
          await closeBtn.addEventListener("click", async () => {
            await infoBox.remove();
          });
        }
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

    const body = await rootDoc.querySelector("body");
    if (body) {
      await body.appendChild(indicator);
    }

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

    if (body) {
      await observer.observe(body, {
        childList: true,
        subtree: true,
        attributes: false,
      });
    }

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

    // Process user input to add timestamps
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
