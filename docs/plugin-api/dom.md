# Working with the DOM

Part of the [Risuai Plugin Development Guide](README.md).

## Two DOM Contexts

Your plugin has access to **two separate DOM contexts**:

1. **Your iframe's DOM** (standard `document` object)
   - Use standard DOM APIs to build your plugin UI.
   - The iframe starts hidden and runs under the [sandbox's content security policy](architecture.md#the-iframe-sandbox).

2. **Main application DOM** (via `getRootDocument()`)
   - Request `mainDom` permission through `getRootDocument()`. The promise resolves to `SafeDocument`
     or `null` if permission is denied or the caller is a chat instance.
   - Use the async `SafeDocument` and `SafeElement` methods to interact with the host document.

## Accessing your Iframe's DOM

Your plugin's iframe has full access to the standard DOM API:

```javascript
// Create elements
const container = document.createElement("div");
const button = document.createElement("button");

// Set content
button.textContent = "Click Me!";
container.appendChild(button);

// Add to iframe body
document.body.appendChild(container);
```

## Accessing the Main Document

**Remember: Use `await` because all API methods are async!**

```javascript
const rootDoc = await Risuai.getRootDocument();
const body = await rootDoc?.querySelector("body");
if (!body) return;

// Create elements
const container = await rootDoc.createElement("div");
const button = await rootDoc.createElement("button");

// Set content
await button.setTextContent("Click Me!");
await container.appendChild(button);

await body.appendChild(container);
await Risuai.onUnload(() => container.remove());
```

## SafeElement API

The `SafeElement` wrapper exposes a subset of DOM operations.

### Element Manipulation

```javascript
// Adding and removing children
await element.appendChild(childElement);
await element.removeChild(childElement);
await element.prepend(childElement);
await element.remove();

// Replacing elements
await element.replaceChild(newChild, oldChild);
await element.replaceWith(newElement);

// Cloning
const copy = await element.cloneNode(true); // deep clone
```

### Text Content

```javascript
// Getting text (remember: async!)
const text = await element.innerText();
const content = await element.textContent();

// Setting text
await element.setTextContent("Hello World");
await element.setInnerText("Hello World");
```

### HTML Content (Auto-Sanitized)

The host sanitizes HTML passed to `setInnerHTML` and `setOuterHTML` with DOMPurify.

```javascript
// Set HTML (safe - scripts are removed)
await element.setInnerHTML('<div class="message">Hello!</div>');

// This will be sanitized - script tag removed
await element.setInnerHTML('<script>alert("XSS")</script>');

// Get HTML
const html = await element.getInnerHTML();
const outerHtml = await element.getOuterHTML();

// Set outer HTML (replaces the element itself, also sanitized)
await element.setOuterHTML('<div class="replaced">Replaced!</div>');
```

### Attributes (Security Restricted)

For security reasons, only `x-` prefixed custom attributes can be directly accessed:

```javascript
//  Allowed - custom attributes
await element.setAttribute("x-plugin-id", "my-id");
const id = await element.getAttribute("x-plugin-id");
```

Use dedicated methods for standard attributes:

```javascript
// For links, use createAnchorElement
const link = await rootDoc.createAnchorElement("https://example.com");

// For styles, use style methods
await element.setStyle("color", "red");
```

### Styling

```javascript
// Individual style properties
await element.setStyle("color", "blue");
await element.setStyle("fontSize", "16px");
const color = await element.getStyle("color");

// Style attribute as string
await element.setStyleAttribute("color: red; font-size: 14px;");
const styleStr = await element.getStyleAttribute();

// CSS classes
await element.addClass("active");
await element.removeClass("inactive");
await element.setClassName("container active");
const className = await element.getClassName();
const isActive = await element.hasClass("active");
```

### Querying and Traversal

```javascript
// Query descendants
const buttons = await element.querySelectorAll(".button");
const firstButton = await element.querySelector(".button");
const byId = await element.getElementById("submit-btn");
const byClass = await element.getElementsByClassName("message");

// Navigation
const children = await element.getChildren();
const parent = await element.getParent();

// Matching
const matches = await element.matches(".selected");
```

Queries and child lists wrap `HTMLElement` nodes. A single-element query returns `null` if its first match
is missing or isn't an `HTMLElement`. Escape dynamic IDs and class names before passing them as selectors.

### Dimensions and Position

```javascript
const height = await element.clientHeight();
const width = await element.clientWidth();
const top = await element.clientTop();
const left = await element.clientLeft();

const rect = await element.getBoundingClientRect();
const rects = await element.getClientRects();
```

`getClientRects()` returns an array of `DOMRect` objects in layout order. Use
`getBoundingClientRect()` for the overall bounds.

### Event Listeners

Event listeners register on the wrapped element and return unique IDs. Normal DOM capture and
bubble propagation applies, including capture listeners on ancestors receiving non-bubbling events.
For document-wide listening, call `getRootDocument()` and register on the returned wrapper (requires
permission).
Listener IDs are tied to the underlying target, so another wrapper for that same target can remove the listener.
Removal uses the original registration options. The host removes these listeners at plugin reload.

```javascript
// Add event listener - returns ID for later removal
const listenerId = await element.addEventListener(
  "click",
  async (event) => {
    console.log("Clicked at", event.clientX, event.clientY, "with button", event.button);
  },
  { capture: false },
);

// Remove event listener using the ID
await element.removeEventListener("click", listenerId);
```

Callbacks receive a plain event summary, without `target`, `currentTarget`, or event methods.
Every event includes `type`. Mouse and pointer events also include `clientX`, `clientY`, `button`,
and `buttons`; keyboard events add `key`, `code`, and `repeat`. Both groups include `altKey`,
`ctrlKey`, `shiftKey`, and `metaKey`. Other allowed events carry only `type`.

**Allowed Events (Unlimited):**

- Mouse: `click`, `dblclick`, `contextmenu`, `mousedown`, `mouseup`, `mousemove`, `mouseover`, `mouseleave`
- Pointer: `pointercancel`, `pointerdown`, `pointerenter`, `pointerleave`, `pointermove`, `pointerout`, `pointerover`, `pointerup`
- Scroll: `scroll`, `scrollend`

**Allowed Events (Random Delay for Anti-Fingerprinting):**

- Keyboard: `keydown`, `keyup`, `keypress`. Delivery is randomly delayed. Key events from password fields or
  fields marked as secret, and keys pressed while the terminal notice is active, are suppressed.

**Blocked Events:**
All other event types are blocked for security reasons.

### Focus

```javascript
await element.focus();
```

### Node Information

```javascript
// Get the tag name (e.g., "DIV", "BUTTON")
const tag = await element.nodeName();

// Get the node type (1 = ELEMENT_NODE)
const type = await element.nodeType();
```

### Scroll Into View

```javascript
// Scroll element into viewport
await element.scrollIntoView();

// With options
await element.scrollIntoView({ behavior: "smooth", block: "center" });
```

### Element Creation

```javascript
const doc = await Risuai.getRootDocument();
if (!doc) return;

// Create regular elements (limited to whitelist)
const div = await doc.createElement("div");
const span = await doc.createElement("span");
const button = await doc.createElement("button");

// Non-whitelisted tags become <div>
const unknown = await doc.createElement("custom-element"); // Creates <div>

// Create validated anchor links
const link = await doc.createAnchorElement("https://example.com");

// Absolute HTTP or HTTPS URLs are accepted.
const badLink = await doc.createAnchorElement("javascript:alert()"); // href becomes '#'
```

## Monitoring DOM Changes

Use `SafeMutationObserver` to watch for changes:

```javascript
const rootDoc = await Risuai.getRootDocument();
const body = await rootDoc?.querySelector("body");
if (!body) return;

// Create observer
// The callback receives a SafeClassArray<SafeMutationRecord>
const observer = await Risuai.createMutationObserver(async (mutations) => {
  const mutationArray = await Risuai.unwarpSafeArray(mutations);
  for (const mutation of mutationArray) {
    // SafeMutationRecord uses async getter methods
    console.log(`Type: ${await mutation.getType()}`);

    // getTarget() returns a SafeElement
    const target = await mutation.getTarget();

    // getAddedNodes() returns SafeClassArray<SafeElement>
    const addedNodes = await Risuai.unwarpSafeArray(await mutation.getAddedNodes());
    for (const node of addedNodes) {
      console.log(`Node added: ${await node.nodeName()}`);
    }

    // getRemovedNodes() also returns SafeClassArray<SafeElement>
    const removedNodes = await Risuai.unwarpSafeArray(await mutation.getRemovedNodes());
    for (const node of removedNodes) {
      console.log(`Node removed: ${await node.nodeName()}`);
    }
  }
});

// Start observing
await observer.observe(body, {
  childList: true,
  subtree: true,
  attributes: true,
});

// Call await observer.disconnect() when you are done observing.
```

`observe(element, options)` takes standard `MutationObserverInit` options and requires an element already in
the main document. The host disconnects the observer on unload. `getAddedNodes()` and `getRemovedNodes()`
include only `HTMLElement` nodes. A non-element mutation target is represented by its parent element, and
records with no element to represent the target are omitted.

## SafeClassArray

`SafeClassArray<T>` is a secure array-like container used in several APIs (e.g., mutation observer callbacks, `getAddedNodes()`, `getRemovedNodes()`). Use `unwarpSafeArray()` to convert it to a standard JavaScript array:

```javascript
// Recommended: use unwarpSafeArray for easy iteration
const items = await Risuai.unwarpSafeArray(safeArray);
for (const item of items) {
  console.log(item);
}

// Or use SafeClassArray methods directly
const length = await safeArray.length();
for (let i = 0; i < length; i++) {
  const item = await safeArray.at(i);
  console.log(item);
}

// Push a new item
await safeArray.push(newItem);
```
