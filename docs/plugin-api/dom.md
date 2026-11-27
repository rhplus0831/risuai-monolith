# Working with the DOM

Part of the [Risuai Plugin Development Guide](README.md).

## Two DOM Contexts

Your plugin has access to **two separate DOM contexts**:

1. **Your iframe's DOM** (standard `document` object)
   - Full access using standard DOM APIs
   - Hidden by default
   - Use for your plugin's custom UI
   - Sandboxed from the main application, no additional security restrictions and breaking changes expected

2. **Main application DOM** (via `getRootDocument()`)
   - Restricted access through `SafeDocument`/`SafeElement` wrappers
   - Use to interact with Risuai's interface
   - Security restrictions prevent malicious behavior
   - Additional restrictions might be added in the future for user safety, including breaking changes.

We recommend using your iframe's DOM for custom UI whenever possible, and only access the main document when absolutely necessary.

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
// Get the root document
const rootDoc = await Risuai.getRootDocument();

// Create elements
const container = await rootDoc.createElement("div");
const button = await rootDoc.createElement("button");

// Set content
await button.setTextContent("Click Me!");
await container.appendChild(button);

// Query existing elements
const chatArea = await rootDoc.querySelector(".chat-container");
if (chatArea) {
  await chatArea.appendChild(container);
}
```

## SafeElement API

The `SafeElement` wrapper provides secure DOM manipulation with these methods:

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

All HTML is automatically sanitized with DOMPurify to prevent XSS attacks:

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

// L Not allowed - will throw error
await element.setAttribute("onclick", "alert()"); // Error!
await element.setAttribute("href", "javascript:..."); // Error!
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

### Dimensions and Position

```javascript
const height = await element.clientHeight();
const width = await element.clientWidth();
const top = await element.clientTop();
const left = await element.clientLeft();

const rect = await element.getBoundingClientRect();
const rects = await element.getClientRects();
```

### Event Listeners

Event listeners register on the wrapped element and return unique IDs. Normal DOM capture and
bubble propagation applies, including capture listeners on ancestors receiving non-bubbling events.
For document-wide listening, call `getRootDocument()` and register on the returned wrapper (requires
permission).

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

- Keyboard: `keydown`, `keyup`, `keypress` (delayed randomly to prevent timing attacks)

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

// Create regular elements (limited to whitelist)
const div = await doc.createElement("div");
const span = await doc.createElement("span");
const button = await doc.createElement("button");

// Non-whitelisted tags become <div>
const unknown = await doc.createElement("custom-element"); // Creates <div>

// Create validated anchor links
const link = await doc.createAnchorElement("https://example.com");

// Only http/https allowed
const badLink = await doc.createAnchorElement("javascript:alert()"); // href becomes '#'
```

## Monitoring DOM Changes

Use `SafeMutationObserver` to watch for changes:

```javascript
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
const rootDoc = await Risuai.getRootDocument();
const body = await rootDoc.querySelector("body");
await observer.observe(body, {
  childList: true,
  subtree: true,
  attributes: true,
});
```

`getAddedNodes()` and `getRemovedNodes()` include only `HTMLElement` nodes. Text nodes and SVG elements are excluded.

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
