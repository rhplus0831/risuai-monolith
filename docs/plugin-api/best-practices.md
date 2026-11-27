# Best Practices and Troubleshooting

Part of the [Risuai Plugin Development Guide](README.md).

## Best Practices

### 1. Always Use Async/Await

All `Risuai` API methods are async - never forget `await`:

```javascript
// L WRONG
const char = Risuai.getCharacter();
console.log(char.name); // undefined or Promise

//  CORRECT
const char = await Risuai.getCharacter();
console.log(char.name); // Works!
```

### 2. Wrap in Try-Catch

Always handle errors gracefully:

```javascript
(async () => {
  try {
    const data = await Risuai.getDatabase();
    // Process data
  } catch (error) {
    console.log(`Error: ${error.message}`);
  }
})();
```

### 3. Use Plugin Storage for Persistence

Prefer `pluginStorage` over `safeLocalStorage` for syncable data:

```javascript
//  Good - syncs across devices
await Risuai.pluginStorage.setItem("settings", JSON.stringify(settings));

// Device-specific only
await Risuai.safeLocalStorage.setItem("device_id", id);
```

### 4. Clean Up Resources

Remove event listeners when done:

```javascript
const listeners = [];

// Store listener IDs
listeners.push(await element.addEventListener("click", handler));

// Clean up
for (const id of listeners) {
  await element.removeEventListener("click", id);
}
```

### 5. Use Modern Naming Conventions

Prefer new API names over deprecated ones:

```javascript
//  Modern
await Risuai.getCharacter();
await Risuai.setCharacter(char);
await Risuai.getArgument(key);

// L Deprecated (still work but avoid)
await Risuai.getChar();
await Risuai.setChar(char);
await Risuai.getArg(key);
```

### 6. Respect the Sandbox

Don't try to break out of the iframe or access restricted APIs. The sandbox is for user security.

### 7. Document Your Plugin

Add clear comments and metadata:

```javascript
//@name my_plugin
//@display-name My Awesome Plugin
//@api 3.0
//@arg api_key string Get your key at https://example.com
//@link https://github.com/user/plugin Documentation
//@link https://github.com/user/plugin/issues Report Issues
```

## Troubleshooting

### My API calls return undefined

**Problem:** Not using `await` on async methods.

```javascript
// L Wrong
const char = Risuai.getCharacter();
console.log(char); // Promise or undefined

//  Correct
const char = await Risuai.getCharacter();
console.log(char); // Actual character object
```

### Can't set element attributes

**Problem:** Trying to set non-`x-` prefixed attributes.

```javascript
// L Wrong - throws error
await element.setAttribute("onclick", "alert()");

//  Correct - use x- prefix for custom attributes
await element.setAttribute("x-custom-id", "my-id");

//  Or use dedicated methods
await element.setStyle("color", "red");
await element.setInnerHTML("<div>Safe content</div>");
```

### Event listeners not working

**Problem:** Using standard addEventListener syntax or not storing the ID.

```javascript
// L Wrong - need await and ID storage
element.addEventListener("click", handler);

//  Correct
const listenerId = await element.addEventListener("click", async (e) => {
  // Handle event
});

// Later, remove with ID
await element.removeEventListener("click", listenerId);
```

### Plugin storage not persisting

**Problem:** Confusing `pluginStorage` with `safeLocalStorage`.

- **`pluginStorage`**: Save-file specific, syncs across devices
- **`safeLocalStorage`**: Device-specific, shared between plugins

```javascript
// For user preferences (syncs)
await Risuai.pluginStorage.setItem("preference", "value");

// For device-specific data
await Risuai.safeLocalStorage.setItem("device_id", "uuid");
```

### Script tags being removed from HTML

**Problem:** This is intentional! All HTML is sanitized with DOMPurify.

```javascript
// Scripts are removed for security
await element.setInnerHTML('<script>alert("XSS")</script>');
// Result: empty element (script removed)

// Use event listeners instead
const button = await rootDoc.createElement("button");
await button.setTextContent("Click Me");
await button.addEventListener("click", async () => {
  console.log("Button clicked!");
});
```

### Can't access iframe DOM from root

**Problem:** Trying to access your iframe's `document` from root or vice versa.

```javascript
// L Wrong - these are separate contexts
const rootDoc = await Risuai.getRootDocument();
await rootDoc.querySelector("#my-iframe-element"); // Won't find it
```

```javascript
//  Correct - access each separately
// Your iframe's DOM:
document.getElementById("my-iframe-element");

// Risuai's main DOM:
const rootDoc = await Risuai.getRootDocument();
await rootDoc.querySelector(".Risuai-element");
```

### Changes not saving to database

**Problem:** Forgetting to call `setDatabase()` or `setDatabaseLite()`.

```javascript
// L Wrong - changes not saved
const db = await Risuai.getDatabase();
db.characters.push(newChar);

//  Correct - save changes
const db = await Risuai.getDatabase();
db.characters.push(newChar);
await Risuai.setDatabase(db); // Or setDatabaseLite(db)
```

---
