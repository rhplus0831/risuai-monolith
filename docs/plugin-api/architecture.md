# Architecture and Core Concepts

Part of the [Risuai Plugin Development Guide](README.md).

## API v3.0 Architecture

### The Iframe Sandbox Model

API v3.0 plugins run inside a **sandboxed iframe** for security. This architecture provides:

1. **Isolation**: Each plugin runs in its own isolated context
2. **Security**: Limited access to the main application prevents data leaks
3. **Custom UI**: The iframe can display custom interfaces
4. **Structured Communication**: Data is safely passed using structured cloning

```
+=====================================+
|   Main Risuai Application          |
|                                     |
|  +===============================+ |
|  |  Plugin Iframe (Hidden)       | |
|  |                               | |
|  |  - Your Plugin Code           | |
|  |  - Custom UI (optional)       | |
|  |  - Risuai API access          | |
|  +===============================+ |
|                                     |
|  Safe DOM Access via getRootDocument()
+=====================================+
```

### Important: Everything is Async!

**CRITICAL:** All API methods in v3.0 return Promises, even if they appear synchronous in the code. **Always use `await` or `.then()`** when calling API methods.

```javascript
// L WRONG - Will not work as expected
const character = Risuai.getCharacter();

//  CORRECT - Always use await
const character = await Risuai.getCharacter();

//  ALSO CORRECT - Using .then()
Risuai.getCharacter().then((character) => {
  // Work with character
});
```

This applies to ALL `Risuai` API methods, including:

- Data access (`getCharacter`, `getDatabase`, etc.)
- DOM operations via `getRootDocument()`
- Storage operations
- All other API methods

## Core Concepts

### Accessing the API

All API v3.0 functionality is available through the global `Risuai` object:

```javascript
// Get character data
const character = await Risuai.getCharacter();

// Access the main document
const rootDoc = await Risuai.getRootDocument();
```

### The `Risuai` Object

The `Risuai` global object is your gateway to all plugin functionality:

```javascript
// Version information
console.log(Risuai.apiVersion); // "3.0"
console.log(Risuai.apiVersionCompatibleWith); // ["3.0"]

// Logging
console.log("This appears as: [Risuai Plugin: PluginName] This...");

// Container management
await Risuai.showContainer("fullscreen"); // Show your iframe UI
await Risuai.hideContainer(); // Hide your iframe UI

// DOM access
const doc = await Risuai.getRootDocument(); // Access main document safely
```
