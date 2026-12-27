/**
 * Risuai Plugin API v3.0 Type Definitions
 *
 * This file provides TypeScript type definitions for the Risuai Plugin API v3.0.
 * All API methods are accessed through the global `risuai` object.
 * All API methods that isn't documented here are considered internal or subject to change without deprecation, and should not be used by plugin developers.
 * 
 * @important **ALL METHODS RETURN PROMISES**
 *
 * Due to the iframe-based sandboxing architecture, ALL method calls go through
 * postMessage communication, which makes them asynchronous. Even methods that
 * appear synchronous in the implementation (like log(), showContainer(), etc.)
 * return Promises when called from the plugin iframe.
 * 
 * for DOM, we recommend using iframe-based UI which uses standard document API
 * instead of accessing the main document directly via getRootDocument(),
 * unless absolutely necessary.
 *
 * **ALWAYS use `await` or `.then()` when calling any risuai method or SafeElement method.**
 *
 * ## Plugin Metadata Headers
 *
 * All plugins must include metadata comments at the very top of the script file:
 *
 * ### Required Metadata
 *
 * - **`//@name`** - Internal plugin name (must be unique, avoid changing after publishing)
 *   ```javascript
 *   //@name my_plugin
 *   ```
 *
 * - **`//@api`** - API version (use `3.0` for new plugins)
 *   ```javascript
 *   //@api 3.0
 *   ```
 *
 * ### Optional Metadata
 *
 * - **`//@display-name`** - User-friendly display name (can be changed freely)
 *   ```javascript
 *   //@display-name My Awesome Plugin
 *   ```
 *
 * - **`//@arg`** - Define plugin arguments for user configuration
 *   ```javascript
 *   //@arg setting_name string Description of the setting
 *   //@arg max_items int Maximum number of items
 *   ```
 *   Supported types: `string`, `int`
 *   Syntax: `//@arg <name> <type> <description and optional metadata>`
 *
 * - **`//@link`** - Add custom links that appear in plugin settings UI
 *   ```javascript
 *   //@link https://example.com/docs Documentation
 *   //@link https://example.com/support Get Support
 *   ```
 *
 * - **`//@update-url`** - URL to check for updates (must support CORS and Range requests)
 *   ```javascript
 *   //@update-url https://raw.githubusercontent.com/username/repo/branch/plugin.js
 *   ```
 *   Recommended: Use GitHub raw file URLs for automatic update checks
 *
 * - **`//@version`** - Plugin version (required for update checks, use Semantic Versioning)
 *   ```javascript
 *   //@version 1.0.0
 *   ```
 *   Should be placed near the top, ideally below `//@name` and `//@api`
 *
 * @example
 * ```typescript
 * //@name MyPlugin
 * //@display-name My Awesome Plugin
 * //@api 3.0
 * //@version 1.0.0
 * //@arg api_key string Your API key
 * //@link https://github.com/user/plugin Documentation
 * //@update-url https://raw.githubusercontent.com/user/repo/main/plugin.js
 *
 * (async () => {
 *   // ALL methods require await
 *   await console.log('Plugin initialized');
 *
 *   const character = await risuai.getCharacter();
 *   await console.log(`Current character: ${character.name}`);
 *
 *   const apiKey = await risuai.getArgument('api_key');
 *
 *   await risuai.registerSetting('My Plugin', async () => {
 *     await risuai.showContainer('fullscreen');
 *     // Build UI...
 *   }, '⚙️', 'html');
 *
 * })();
 * ```
 */

// ============================================================================
// MCP Types
// ============================================================================

/**
 * Inlay asset shape returned by `risuai.readInlay`.
 */
interface InlayAssetForPlugin {
    /** Creation time in milliseconds since the Unix epoch, if recorded. */
    created?: number;
    /** Stored signature text, or a base64 data URI for an image, video or audio file. */
    data: string;
    /** File extension without leading dot (e.g. `"png"`, `"webp"`, `"mp3"`) */
    ext: string;
    /** Original asset filename */
    name: string;
    /** Asset category */
    type: 'image' | 'video' | 'audio' | 'signature';
    /** Pixel height (for images/videos) */
    height?: number;
    /** Pixel width (for images/videos) */
    width?: number;
}

/**
 * MCP tool definition
 */
interface MCPToolDef {
    /** Tool name */
    name: string;
    /** Tool description */
    description: string;
    /** JSON schema for input validation */
    inputSchema: any;
    /** Annotations for the tool, can be used for documentation or metadata */
    annotations?: any;
}

/**
 * Text content returned from an MCP tool call
 */
interface MCPToolCallTextContent {
    type: 'text';
    text: string;
}

/**
 * Image or audio content returned from an MCP tool call
 */
interface MCPToolCallImageAudioContent {
    type: 'image' | 'audio';
    /** Base64 encoded data */
    data: string;
    /** e.g. 'image/png', 'image/jpeg' */
    mimeType: string;
}

/**
 * Resource content returned from an MCP tool call
 */
interface MCPToolCallResourceContent {
    type: 'resource';
    resource: {
        uri: string;
        mimeType: string;
        text: string;
    };
}

/** Link to a named resource returned from an MCP tool call. */
interface MCPToolCallResourceLinkContent {
    type: 'resource_link';
    uri: string;
    name: string;
    mimeType?: string;
}

/**
 * Content types that can be returned from an MCP tool call
 */
type MCPToolCallContent =
    | MCPToolCallTextContent
    | MCPToolCallImageAudioContent
    | MCPToolCallResourceContent
    | MCPToolCallResourceLinkContent;

// ============================================================================
// TTS Hook Types
// ============================================================================

/**
 * Context passed to a TTS preprocessor hook. Preprocessors receive the text
 * that is about to be spoken and may transform it before synthesis.
 */
interface BeforeTTSContext {
    /** The text that will be sent to the TTS provider. */
    text: string;
    /** The provider the current character is configured to use (e.g. 'openai', 'gptsovits'). */
    ttsMode: string;
    /** The stable character id (character.chaId). Use risuai.getCharacter() if you need the full object. */
    characterId: string;
}

/**
 * Return value of a TTS preprocessor hook. Omit fields to leave them unchanged.
 */
interface BeforeTTSResult {
    /** Replace the text that will be synthesized. */
    text?: string;
    /** If true, abort the entire TTS playback for this message (no subsequent hooks run, no audio is played). */
    skip?: boolean;
}

/**
 * Context passed to a TTS postprocessor hook. Postprocessors receive the raw
 * encoded audio bytes returned by the provider, before they are decoded for
 * playback. To access PCM, call `await new AudioContext().decodeAudioData(ctx.audio)`.
 */
interface AfterTTSContext {
    /** Raw encoded audio as returned by the provider (mp3, wav, etc.). */
    audio: ArrayBuffer;
    /** MIME type of the audio (e.g. 'audio/mpeg', 'audio/wav'). Best-effort. */
    mimeType: string;
    /** The provider that produced this audio. */
    ttsMode: string;
    /** Stable character id. */
    characterId: string;
}

/**
 * Return value of a TTS postprocessor hook. Omit fields to leave them unchanged.
 */
interface AfterTTSResult {
    /** Replace the audio bytes that will be played. If you change the codec, set mimeType too. */
    audio?: ArrayBuffer;
    /** Updated MIME type (if you changed the codec). */
    mimeType?: string;
    /** If true, skip playback entirely (hooks after this one are not called). */
    skip?: boolean;
}

// ============================================================================
// Core Types
// ============================================================================

/**
 * OpenAI-format chat message
 */
interface OpenAIChat {
    role: 'system' | 'user' | 'assistant' | 'function';
    content: string;
    name?: string;
    function_call?: {
        name: string;
        arguments: string;
    };
}

/**
 * Returned response for UI part registration
 */

interface UIPartResponse {
    id: string;
}

/**
 * Container display mode
 */
type ContainerMode = 'fullscreen';

/**
 * Icon type for UI elements
 */
type IconType = 'html' | 'img' | 'none';

/**
 * Script handler mode
 */
type ScriptMode = 'display' | 'output' | 'input' | 'process';

/**
 * Replacer type
 */
type ReplacerType = 'beforeRequest' | 'afterRequest';

/**
 * Argument passed to chat lifecycle listeners
 */
type ChatOutputListenerArg = {
    /** Current character */
    char: any;
    /** Current chat */
    chat: any;
    /** Index of the chat owner among visible characters. Use with `setCharacterToIndex`. */
    characterIndex: number;
    /** Index of the chat within the character. Use with `setChatToIndex`. */
    chatIndex: number;
    /** Current index of the generated message in `chat.message`, or -1 if it is no longer present */
    messageIndex: number;
};

/**
 * Risuai Plugin definition
 */
interface RisuPlugin {
    /** Plugin name (identifier) */
    name: string;
    /** Display name shown in UI */
    displayName?: string;
    /** Plugin script code */
    script: string;
    /** Argument type definitions */
    arguments: { [key: string]: 'int' | 'string' | string[] };
    /** Actual argument values. Empty in the rows of other plugins that getDatabase() returns. */
    realArg: { [key: string]: number | string };
    /** API version */
    version?: '3.0';
    /** Custom links for plugin UI */
    customLink: {
        link: string;
        hoverText?: string;
    }[];
    /** Argument metadata */
    argMeta: { [key: string]: {[key: string]: string} };
    /** Plugin version string */
    versionOfPlugin?: string;
    /** Update check URL */
    updateURL?: string;
    /** Wait for this plugin before remote-host completion notifications; controlled by user settings and preserved on replacement */
    completionWait?: boolean;
    /** Required quiet time in seconds; controlled by user settings and preserved on replacement */
    completionQuietSeconds?: number;
    /** Run a chat instance per chat, only while instanceLocalKeys lists a key; controlled by user settings and preserved on replacement */
    chatInstances?: boolean;
    /** pluginStorage keys private to each loaded instance of this plugin; controlled by user settings and preserved on replacement */
    instanceLocalKeys?: string[];
    /** Refuse auxiliary LLM requests on a device where this plugin is turned off; controlled by user settings and preserved on replacement */
    neededForAuxRequests?: boolean;
}

/**
 * Risuai Module definition
 */
interface RisuModule {
    /** Module name */
    name: string;
    /** Module description */
    description: string;
    /** Lorebook entries */
    lorebook?: any[];
    /** Regex scripts */
    regex?: any[];
    /** CommonJS code */
    cjs?: string;
    /** Trigger scripts */
    trigger?: any[];
    /** Module ID */
    id: string;
    /** Low level system access */
    lowLevelAccess?: boolean;
    /** Hide icon in UI */
    hideIcon?: boolean;
    /** Background embedding */
    backgroundEmbedding?: string;
    /** Module assets */
    assets?: [string, string, string][];
    /** Module namespace */
    namespace?: string;
    /** Custom module toggle */
    customModuleToggle?: string;
    /** MCP module configuration */
    mcp?: any;
}

/**
 * User persona definition
 */
interface Persona {
    /** Persona prompt/description */
    personaPrompt: string;
    /** Persona name */
    name: string;
    /** Persona icon */
    icon: string;
    /** Use large portrait */
    largePortrait?: boolean;
    /** Persona ID */
    id?: string;
    /** Persona note */
    note?: string;
    /** Linked module IDs, active in the chats bound to this persona (MCP modules excepted) */
    modules?: string[];
}

/**
 * Database subset with limited access to allowed keys only.
 * Plugins can only access these specific database properties for security.
 */
/** Host-issued, enumerable token that survives RPC and object spreading. Never persist it yourself. */
type PluginRead<T> = T & { __risuReadToken?: string };
/** Supply the original token explicitly when constructing a new write object. */
interface PluginWriteOptions { readToken?: string }
/** Optional structured write outcome; legacy setters may still return undefined on refusal. `conflicts` also names what was left out because the user did not agree to it. */
interface PluginWriteResult { applied: boolean; conflicts: string[] }

/** Held metadata for an active chat, listed in chat order. */
interface PluginChatSummary {
    id: string;
    name: string;
    lastMessageAt?: number;
    /** Whitespace-collapsed preview of the last message. */
    lastMessagePreview?: string;
}

interface DatabaseSubset {
    /**
     * Characters in storage order. Archived group chats stay stored and are hidden from plugins.
     * A group chaId is treated as missing.
     */
    characters?: PluginRead<any>[];
    /** Risuai modules */
    modules?: RisuModule[];
    /** Enabled module IDs */
    enabledModules?: string[];
    /** Module integration settings */
    moduleIntergration?: string;
    /** User personas */
    personas?: Persona[];
    /** Plugin instances */
    plugins?: RisuPlugin[];
    /** Plugin custom storage object */
    pluginCustomStorage?: {[key: string]: any};
    /** AI temperature setting (0-100) */
    temperature?: number;
    /** Ask before removing messages */
    askRemoval?: boolean;
    /**
     * Maximum context tokens from the main slot's profile (the schema default if it is missing).
     * Writing changes that profile for every preset using it. The same value is a no-op;
     * a changed value is refused when the main profile is missing.
     */
    maxContext?: number;
    /** Maximum response tokens */
    maxResponse?: number;
    /** Frequency penalty (0-100) */
    frequencyPenalty?: number;
    /** Presence penalty (0-100) */
    PresensePenalty?: number;
    /** UI theme name */
    theme?: string;
    /** Text theme name */
    textTheme?: string;
    /** Line height setting */
    lineHeight?: number;
    /** The model preset's auxiliary-model toggle; writing sets the toggle. */
    seperateModelsForAxModels?: boolean;
    /**
     * Auxiliary model IDs derived from the slots, never profile IDs. An unset slot or missing
     * profile reads as "". Each supplied mode is written with these rules, in order:
     * 1. The value currently read: no change, even with duplicate model IDs or a missing profile.
     * 2. "": clear the slot.
     * 3. Exactly one profile with that model ID: select it.
     * 4. No matching profile: use a bare model-ID slot, unless the definition needs a profile.
     * 5. Several matching profiles: refuse the write.
     * Definitions needing a profile: reverse_proxy, openrouter, nanogpt, ollama-hosted,
     * ollama-cloud, ooba, mancer, kobold, custom, and any xcustom::: ID.
     * A refused mode keeps its old value with a console warning; other modes and keys still apply.
     */
    seperateModels?: {
        memory: string;
        emotion: string;
        translate: string;
        otherAx: string;
    };
    /** Custom CSS styles. A save that adds a server to it asks the user for that server, as a request does. */
    customCSS?: string;
    /** Custom GUI HTML. A save that adds a server to its styles asks the user for that server, as a request does. */
    guiHTML?: string;
    /** Color scheme name */
    colorSchemeName?: string;
    /** The index of this client's selected persona in `personas` (setting it selects on this client only) */
    selectedPersona?: number;
    /** The character list's order: character ids and folders of character ids, excluding archived groups */
    characterOrder?: (string | CharacterFolder)[];
}

/** The database subset with chat summaries in place of each character's chats and chatPage. */
interface DatabaseSubsetWithChatSummaries extends DatabaseSubset {
    characters?: PluginRead<{ chatSummaries: PluginChatSummary[]; [key: string]: any }>[];
}

/** A folder in the character list's order. */
interface CharacterFolder {
    name: string;
    data: string[];
    color: string;
    id: string;
    imgFile?: string;
    img?: string;
}

// ============================================================================
// Color Scheme & Text Theme Types
// ============================================================================

/**
 * Color scheme definition for UI theming.
 */
interface ColorScheme {
    bgcolor: string;
    darkbg: string;
    borderc: string;
    selected: string;
    draculared: string;
    textcolor: string;
    textcolor2: string;
    darkBorderc: string;
    darkbutton: string;
    type: 'light' | 'dark';
}

/**
 * Custom text theme definition for chat text colors.
 */
interface CustomTextTheme {
    FontColorStandard: string;
    FontColorBold: string;
    FontColorItalic: string;
    FontColorItalicBold: string;
    FontColorQuote1: string;
    FontColorQuote2: string;
}

// ============================================================================
// SafeElement API
// ============================================================================

/**
 * SafeElement provides secure DOM manipulation with restricted access.
 * All methods are asynchronous.
 *
 * @example
 * ```typescript
 * const doc = await risuai.getRootDocument();
 * const element = await doc?.querySelector('.my-element');
 * if (!element) return;
 *
 * // Set text content
 * await element.setTextContent('Hello World');
 *
 * // Add CSS class
 * await element.addClass('active');
 *
 * // Add event listener
 * const id = await element.addEventListener('click', async () => {
 *   console.log('Clicked!');
 * });
 * ```
 */
interface SafeElement {
    // ========== Element Manipulation ==========

    /**
     * Appends a child element
     * @param child - The child element to append
     */
    appendChild(child: SafeElement): Promise<void>;

    /**
     * Removes a child element
     * @param child - The child element to remove
     */
    removeChild(child: SafeElement): Promise<void>;

    /**
     * Replaces a child element with a new element
     * @param newChild - The new child element
     * @param oldChild - The old child element to replace
     */
    replaceChild(newChild: SafeElement, oldChild: SafeElement): Promise<void>;

    /**
     * Replaces this element with another element
     * @param newElement - The element to replace with
     */
    replaceWith(newElement: SafeElement): Promise<void>;

    /**
     * Clones this element
     * @param deep - If true, clones descendants as well
     * @returns A cloned SafeElement
     */
    cloneNode(deep?: boolean): Promise<SafeElement>;

    /**
     * Prepends a child element at the beginning
     * @param child - The child element to prepend
     */
    prepend(child: SafeElement): Promise<void>;

    /**
     * Removes this element from the DOM
     */
    remove(): Promise<void>;

    // ========== Text Content ==========

    /**
     * Gets the inner text of this element
     * @returns The inner text
     */
    innerText(): Promise<string>;

    /**
     * Gets the text content of this element
     * @returns The text content
     */
    textContent(): Promise<string | null>;

    /**
     * Sets the text content of this element
     * @param value - The text content to set
     */
    setTextContent(value: string): Promise<void>;

    /**
     * Sets the inner text of this element
     * @param value - The inner text to set
     */
    setInnerText(value: string): Promise<void>;

    // ========== HTML Content (Auto-Sanitized) ==========

    /**
     * Gets the inner HTML of this element
     * @returns The inner HTML
     */
    getInnerHTML(): Promise<string>;

    /**
     * Gets the outer HTML of this element
     * @returns The outer HTML
     */
    getOuterHTML(): Promise<string>;

    /**
     * Sets the inner HTML of this element (automatically sanitized with DOMPurify)
     * @param value - The HTML content to set (scripts will be removed)
     *
     * @example
     * ```typescript
     * // Safe HTML
     * await element.setInnerHTML('<div>Hello <strong>World</strong></div>');
     *
     * // Scripts are removed for security
     * await element.setInnerHTML('<script>alert("XSS")</script>'); // Results in empty element
     * ```
     */
    setInnerHTML(value: string): Promise<void>;

    /**
     * Sets the outer HTML of this element (automatically sanitized with DOMPurify)
     * @param value - The HTML content to set (scripts will be removed)
     */
    setOuterHTML(value: string): Promise<void>;

    // ========== Attributes (Restricted) ==========

    /**
     * Sets a custom attribute (only 'x-' prefixed attributes allowed)
     * @param name - Attribute name (must start with 'x-')
     * @param value - Attribute value
     * @throws Error if attribute name doesn't start with 'x-'
     *
     * @example
     * ```typescript
     * // ✅ Allowed
     * await element.setAttribute('x-plugin-id', 'my-id');
     *
     * // ❌ Not allowed - will throw error
     * await element.setAttribute('onclick', 'alert()'); // Error!
     * ```
     */
    setAttribute(name: string, value: string): Promise<void>;

    /**
     * Gets a custom attribute (only 'x-' prefixed attributes allowed)
     * @param name - Attribute name (must start with 'x-')
     * @returns The attribute value or null
     * @throws Error if attribute name doesn't start with 'x-'
     */
    getAttribute(name: string): Promise<string | null>;

    // ========== Styling ==========

    /**
     * Sets a style property
     * @param property - CSS property name
     * @param value - CSS property value
     *
     * @example
     * ```typescript
     * await element.setStyle('color', 'red');
     * await element.setStyle('fontSize', '16px');
     * ```
     */
    setStyle(property: string, value: string): Promise<void>;

    /**
     * Gets a style property value
     * @param property - CSS property name
     * @returns The style property value
     */
    getStyle(property: string): Promise<string>;

    /**
     * Gets the style attribute as a string
     * @returns The style attribute value
     */
    getStyleAttribute(): Promise<string>;

    /**
     * Sets the style attribute as a string
     * @param value - CSS style string
     *
     * @example
     * ```typescript
     * await element.setStyleAttribute('color: red; font-size: 16px; margin: 10px;');
     * ```
     */
    setStyleAttribute(value: string): Promise<void>;

    /**
     * Adds a CSS class
     * @param className - Class name to add
     */
    addClass(className: string): Promise<void>;

    /**
     * Removes a CSS class
     * @param className - Class name to remove
     */
    removeClass(className: string): Promise<void>;

    /**
     * Sets the class name(s)
     * @param className - Space-separated class names
     */
    setClassName(className: string): Promise<void>;

    /**
     * Gets the class name(s)
     * @returns Space-separated class names
     */
    getClassName(): Promise<string>;

    /**
     * Checks if element has a specific class
     * @param className - Class name to check
     * @returns True if element has the class
     */
    hasClass(className: string): Promise<boolean>;

    // ========== Focus ==========

    /**
     * Focuses this element
     */
    focus(): Promise<void>;

    // ========== Traversal and Querying ==========

    /**
     * Gets all child elements
     * @returns SafeClassArray of child SafeElements
     */
    getChildren(): Promise<SafeClassArray<SafeElement>>;

    /**
     * Gets the parent element
     * @returns Parent SafeElement or null
     */
    getParent(): Promise<SafeElement | null>;

    /**
     * Queries all descendant elements matching a selector
     * @param selector - CSS selector
     * @returns SafeClassArray of matching SafeElements
     */
    querySelectorAll(selector: string): Promise<SafeClassArray<SafeElement>>;

    /**
     * Queries the first descendant element matching a selector
     * @param selector - CSS selector
     * @returns Matching SafeElement or null
     */
    querySelector(selector: string): Promise<SafeElement | null>;

    /**
     * Gets an element by ID
     * @param id - Element ID
     * @returns SafeElement or null
     */
    getElementById(id: string): Promise<SafeElement | null>;

    /**
     * Gets elements by class name
     * @param className - Class name
     * @returns SafeClassArray of matching SafeElements
     */
    getElementsByClassName(className: string): Promise<SafeClassArray<SafeElement>>;

    /**
     * Checks if element matches a selector
     * @param selector - CSS selector
     * @returns True if element matches
     */
    matches(selector: string): Promise<boolean>;

    // ========== Dimensions and Position ==========

    /**
     * Gets the client height
     * @returns Client height in pixels
     */
    clientHeight(): Promise<number>;

    /**
     * Gets the client width
     * @returns Client width in pixels
     */
    clientWidth(): Promise<number>;

    /**
     * Gets the top border width
     * @returns Top border width in pixels
     */
    clientTop(): Promise<number>;

    /**
     * Gets the left border width
     * @returns Left border width in pixels
     */
    clientLeft(): Promise<number>;

    /**
     * Gets the bounding rectangle
     * @returns DOMRect object
     */
    getBoundingClientRect(): Promise<DOMRect>;

    /**
     * Gets all client rectangles
     * @returns Array of DOMRect objects in layout order
     */
    getClientRects(): Promise<DOMRect[]>;

    // ========== Node Information ==========

    /**
     * Gets the node name (tag name)
     * @returns Node name (e.g., "DIV")
     */
    nodeName(): Promise<string>;

    /**
     * Gets the node type
     * @returns Node type (1 for ELEMENT_NODE)
     */
    nodeType(): Promise<number>;

    // ========== Event Listeners ==========

    /**
     * Adds an event listener
     * @param type - Event type (limited to allowed events)
     * @param listener - Event handler function
     * @param options - Event listener options
     * @returns Unique listener ID for later removal
     *
     * Allowed events (without delay):
     * - Mouse: click, dblclick, contextmenu, mousedown, mouseup, mousemove, mouseover, mouseleave
     * - Pointer: pointercancel, pointerdown, pointerenter, pointerleave, pointermove, pointerout, pointerover, pointerup
     * - Scroll: scroll, scrollend
     *
     * Allowed events (with random delay for anti-fingerprinting):
     * - Keyboard: keydown, keyup, keypress
     * Keyboard events originating in password or credential fields are never delivered.
     *
     * listener function receives trimmed event object with common properties only.
     * Listeners receive events that reach the element through normal DOM propagation
     * (capture or bubbling, per the options). For document-wide listening, use the
     * SafeDocument from getRootDocument().
     * 
     * @example
     * ```typescript
     * const id = await element.addEventListener('click', async (event) => {
     *   console.log('Element clicked!');
     * });
     *
     * // Later, remove the listener
     * await element.removeEventListener('click', id);
     * ```
     */
    addEventListener(
        type: string,
        listener: (event: any) => void,
        options?: boolean | AddEventListenerOptions
    ): Promise<string>;

    /**
     * Removes an event listener using its ID
     * @param type - Event type (kept for compatibility; removal uses the stored registration)
     * @param id - Listener ID returned by addEventListener on this wrapper
     * @param options - Event listener options (kept for compatibility; removal uses the stored registration)
     */
    removeEventListener(
        type: string,
        id: string,
        options?: boolean | EventListenerOptions
    ): Promise<void>;

    /**
     * Scrolls the element into view
     * @param options - Scroll options or boolean for alignment
     */
    scrollIntoView(options?: boolean | ScrollIntoViewOptions): Promise<void>;
}

// ============================================================================
// SafeDocument API
// ============================================================================

/**
 * SafeDocument extends SafeElement with document-specific methods.
 * Provides secure access to the main Risuai document.
 *
 * Note that this SHOULD NOT be used unless absolutely necessary.
 * use other risuai APIs whenever possible, especially using iframe UI
 * 
 * Additional restrictions might be added in the future for user safety, including breaking changes.
 * 
 * @example
 * ```typescript
 * const doc = await risuai.getRootDocument();
 * if (!doc) return;
 *
 * // Create elements (whitelist only)
 * const div = await doc.createElement('div');
 * const button = await doc.createElement('button');
 *
 * // Create anchor with URL validation
 * const link = await doc.createAnchorElement('https://example.com');
 * ```
 */
interface SafeDocument extends SafeElement {
    /**
     * Creates an element (limited to whitelisted tags)
     * @param tagName - HTML tag name
     * @returns Promise resolving to SafeElement across the iframe bridge
     *
     * @note Non-whitelisted tags are replaced with 'div'
     *
     * @example
     * ```typescript
     * const div = await doc.createElement('div'); // ✅ Allowed
     * const custom = await doc.createElement('custom-element'); // Creates <div> instead
     * ```
     */
    createElement(tagName: string): Promise<SafeElement>;

    /**
     * Creates an anchor element with URL validation
     * @param href - URL for the anchor (only http/https allowed)
     * @returns Promise resolving to a SafeElement (anchor) across the iframe bridge
     *
     * @note Invalid URLs or non-http(s) protocols default to '#'
     *
     * @example
     * ```typescript
     * const link = await doc.createAnchorElement('https://example.com'); // ✅ Valid
     * const bad = await doc.createAnchorElement('javascript:alert()'); // href becomes '#'
     * ```
     */
    createAnchorElement(href: string): Promise<SafeElement>;
}

// ============================================================================
// SafeClassArray
// ============================================================================

/**
 * SafeClassArray provides array-like access to collections with restricted operations.
 * This class is used for safe transfer of arrays of SafeElements or other classes.
 * All methods are asynchronous unlike standard arrays.
 *
 * @example
 * ```typescript
 * 
 * const safeArray = mySafeArray //provided from some API
 * 
 * // We recommend using helper function unwarpSafeArray and handle it
 * const array = await risuai.unwarpSafeArray(safeArray);
 * for(const item of array){
 *  console.log(item);
 * }
 * 
 * // You can still use the SafeClassArray methods directly though
 * const length = await safeArray.length();
 * for(let i = 0; i < length; i++){
 *   const item = await safeArray.at(i);
 *   console.log(item);
 * }
 * 
 * ```
 */
interface SafeClassArray<T> {
    /**
     * Gets an item at a specific index
     * @param index - Array index (supports negative indexing)
     * @returns Item at index or undefined
     */
    at(index: number): Promise<T | undefined>;

    /**
     * Gets the length of the array
     * @returns Number of items in array
     */
    length(): Promise<number>;

    /**
     * Adds an item to the end of the array
     * @param item - Item to add
     */
    push(item: T): Promise<void>;
}

// ============================================================================
// SafeMutationObserver
// ============================================================================

/**
 * Mutation record from SafeMutationObserver
 */
interface SafeMutationRecord {
    /** Type of mutation */
    getType(): Promise<string>;
    /** Target element, or the parent element for a non-element target; parentless records are omitted. */
    getTarget(): Promise<SafeElement>;
    /** Added nodes in mutation */
    getAddedNodes(): Promise<SafeClassArray<SafeElement>>;
    /** Removed nodes in mutation */
    getRemovedNodes(): Promise<SafeClassArray<SafeElement>>;
}

/**
 * Callback for SafeMutationObserver
 */
type SafeMutationCallback = (mutations: SafeClassArray<SafeMutationRecord>) => void;

/**
 * SafeMutationObserver watches for DOM changes in the main document
 */
interface SafeMutationObserver {
    /**
     * Starts observing an element for changes
     * @param element - SafeElement to observe
     * @param options - MutationObserver options
     * @returns Promise that resolves when observer is set up
     */
    observe(element: SafeElement, options: MutationObserverInit): Promise<void>;

    /**
     * Stops observing all target elements for changes
     */
    disconnect(): Promise<void>;
}

// ============================================================================
// Storage APIs
// ============================================================================

/**
 * What an `onStorageDiscarded` listener receives: the storage keys whose unsaved value another tab's
 * or device's write replaced.
 */
interface StorageDiscardedEvent {
    type: "storageDiscarded";
    /** This plugin's lost keys without owner prefixes, plus legacy lost keys or keys exposed by a discarded clear(). */
    pluginStorage: string[];
    /** Keys of `getLocalPluginStorage()` */
    localPluginStorage: string[];
    /** Whether other values were replaced too, such as custom keys written through `setDatabase` (their names are not listed) */
    customStorage: boolean;
}

/**
 * Storage owned by the plugin's internal name that syncs with save files. Two plugins' same key stays separate.
 * Legacy values remain readable until claimed on write; clear() stops reading them without deleting them for others.
 * Names containing U+0000 retain shared legacy storage.
 *
 * **All methods return Promises** due to iframe message passing.
 *
 * @example
 * ```typescript
 * // Store data (async)
 * await risuai.pluginStorage.setItem('user_preference', 'dark_mode');
 * await risuai.pluginStorage.setItem('score', 42);
 *
 * // Retrieve data (async)
 * const pref = await risuai.pluginStorage.getItem('user_preference');
 *
 * // Get all keys (async)
 * const keys = await risuai.pluginStorage.keys();
 * ```
 */
interface PluginStorage {
    /**
     * Gets an item from storage
     * @param key - Storage key
     * @returns Promise resolving to stored value or null
     */
    getItem(key: string): Promise<any | null>;

    /**
     * Gets a detached value (null if absent), an opaque per-key version, and the shared storage revision.
     * Instance-local keys return their instance's local revision instead.
     */
    getItemWithVersion(key: string): Promise<{ value: any | null; version: string; revision: number }>;

    /**
     * Sets an owned item, moving a visible legacy value under this key into this plugin's storage
     * @param key - Storage key
     * @param value - Value to store (any JSON-serializable value)
     * @param options - Explicit expectations; every supplied expectation must match or the Promise rejects.
     * Omitting options keeps last-writer-wins behavior, even after a previous read or write.
     * @returns Promise that resolves when the write is queued for background saving, not when it is saved (see `onStorageDiscarded`)
     */
    setItem(key: string, value: any, options?: { expectedValue?: unknown; expectedVersion?: string; expectedRevision?: number }): Promise<void>;

    /**
     * Removes this plugin's item and any visible legacy value under this key
     * @param key - Storage key
     * @param options - Explicit expectations; every supplied expectation must match or the Promise rejects.
     * Omitting options removes the current value without checking previous reads or writes.
     * @returns Promise that resolves when the removal is queued for background saving, not when it is saved (see `onStorageDiscarded`)
     */
    removeItem(key: string, options?: { expectedValue?: unknown; expectedVersion?: string; expectedRevision?: number }): Promise<void>;

    /**
     * Clears only this plugin's items and stops reading legacy values; other plugins' data stays
     * @param expectedRevision - Optional shared storage revision from a persisted key's getItemWithVersion.
     * A mismatch rejects, including after another plugin's storage changes. Omit it for an unconditional clear.
     * @returns Promise that resolves when the clear is queued for background saving, not when it is saved (see `onStorageDiscarded`)
     */
    clear(expectedRevision?: number): Promise<void>;

    /**
     * Gets a key by index
     * @param index - Key index
     * @returns Promise resolving to key name or null
     */
    key(index: number): Promise<string | null>;

    /**
     * Gets all storage keys
     * @returns Promise resolving to array of key names
     */
    keys(): Promise<string[]>;

    /**
     * Gets the number of items in storage
     * @returns Promise resolving to item count
     */
    length(): Promise<number>;
}

/**
 * Storage shared between all plugins, saved on the self-host server (it follows the user across
 * browsers). Values must be plain JSON; anything else is rejected with a `TypeError`.
 * Uses generic types for flexible value storage.
 *
 * **All methods return Promises** due to iframe message passing.
 *
 * @example
 * ```typescript
 * const storage = await risuai.getLocalPluginStorage();
 *
 * // Store any JSON-serializable data
 * await storage.setItem('config', { theme: 'dark', fontSize: 14 });
 *
 * // Retrieve data with type safety
 * const config = await storage.getItem<{ theme: string; fontSize: number }>('config');
 *
 * // List all keys
 * const keys = await storage.keys();
 *
 * // Clear all plugin data
 * await storage.clear();
 * ```
 */
interface SafeLocalPluginStorage {
    /**
     * Gets an item from storage
     * @param key - Storage key
     * @returns Promise resolving to stored value or null
     */
    getItem<T>(key: string): Promise<T | null>;

    /**
     * Sets an item in storage
     * @param key - Storage key
     * @param value - Value to store (any JSON-serializable value)
     * @returns Promise that resolves when the write is queued for background saving, not when it is saved (see `onStorageDiscarded`)
     */
    setItem<T>(key: string, value: T): Promise<void>;

    /**
     * Removes an item from storage
     * @param key - Storage key
     * @returns Promise that resolves when the removal is queued for background saving, not when it is saved (see `onStorageDiscarded`)
     */
    removeItem(key: string): Promise<void>;

    /**
     * Gets all storage keys
     * @returns Promise resolving to array of key names
     */
    keys(): Promise<string[]>;

    /**
     * Clears all items from storage
     * @returns Promise that resolves when the clear is queued for background saving, not when it is saved (see `onStorageDiscarded`)
     */
    clear(): Promise<void>;
}

/**
 * Device-specific storage shared between plugins
 *
 * **All methods return Promises** due to iframe message passing.
 *
 * @example
 * ```typescript
 * await risuai.safeLocalStorage.setItem('device_id', 'unique-id');
 * const deviceId = await risuai.safeLocalStorage.getItem('device_id');
 * ```
 */
interface SafeLocalStorage {
    getItem(key: string): Promise<string | null>;
    setItem(key: string, value: string): Promise<void>;
    removeItem(key: string): Promise<void>;
    clear(): Promise<void>;
    key(index: number): Promise<string | null>;
    keys(): Promise<string[]>;
}

// ============================================================================
// Provider API
// ============================================================================

/**
 * Arguments passed to custom AI providers
 */
interface ProviderArguments {
    /** Chat message history */
    prompt_chat: OpenAIChat[];
    /** Temperature setting */
    temperature: number;
    /** Maximum tokens to generate */
    max_tokens: number;
    /** Frequency penalty */
    frequency_penalty: number;
    /** Minimum probability */
    min_p: number;
    /** Presence penalty */
    presence_penalty: number;
    /** Repetition penalty */
    repetition_penalty: number;
    /** Top-K sampling */
    top_k: number;
    /** Top-P sampling */
    top_p: number;
    /** The host always passes the API version 'v3' to provider callbacks. */
    mode: 'v3';
}

/**
 * Provider response
 */
interface ProviderResponse {
    /** Whether the request was successful */
    success: boolean;
    /** Generated content (string or stream) */
    content: string | ReadableStream<string>;
    /**
     * Set to `true` on a failed response (`success: false`) to stop Risuai from
     * retrying the request, for errors a retry cannot fix (e.g. an invalid request).
     * Defaults to `false`: failures are retried up to the user's request retry count.
     */
    noRetry?: boolean;
}

/**
 * Provider function type
 */
type ProviderFunction = (
    args: ProviderArguments,
    abortSignal?: AbortSignal
) => Promise<ProviderResponse>;

/**
 * Provider options
 */
interface ProviderOptions {
    /** Tokenizer name (e.g. 'cl100k_base') used only when the tab supplies token settings for the legacy 'custom' model. */
    tokenizer?: string;
    /** Retained for compatibility. The host never calls this function. The 'custom' tokenizer uses 'cl100k_base'. */
    tokenizerFunc?: (content: string) => number[] | Promise<number[]>;
}

/**
 * Embedding index for vector similarity search.
 * Created via {@link RisuaiPluginAPI.createEmbeddingIndex}.
 */
interface EmbeddingIndex {
    /**
     * Adds texts to the embedding index for later similarity search.
     * Texts already in this index, and duplicates within `texts`, are skipped.
     * Embeddings share a cache with the app's other embedding features.
     * Checks the `embedding` permission on every call; does nothing if it is denied or the plugin is unloading.
     * @param texts - Array of text strings to index
     * @throws Error if `texts` is not an array of strings
     */
    addText(texts: string[]): Promise<void>;

    /**
     * Searches the index for texts most similar to the query, returning scored results.
     * Uses the user's embedding model from when the index was created.
     * Checks the `embedding` permission on every call.
     * @param query - The query string to compare against indexed texts
     * @returns Array of `[text, score]` tuples sorted by descending similarity, or empty array if permission denied or unloading
     * @throws Error if `query` is not a string
     */
    similaritySearchScored(query: string): Promise<[string, number][]>;
}

/** A standalone model request returns a result object, including on model failure. */
type PluginModelResponse = {
    model?: string;
    special?: { emotion?: string };
} & (
    | { type: 'success' | 'fail'; result: string; noRetry?: boolean; failByServerError?: boolean }
    | { type: 'streaming'; result: ReadableStream<Record<string, string>> }
    | { type: 'multiline'; result: ['user' | 'char', string][] }
);

// ============================================================================
// Risuai Global API
// ============================================================================

/**
 * Risuai Plugin API v3.0
 *
 * All methods are accessed through the global `risuai` object.
 *
 * @important All methods are asynchronous unless otherwise noted.
 * Always use `await` or `.then()` when calling API methods.
 */
interface RisuaiPluginAPI {
    // ========== Version Information ==========

    /** API version string */
    apiVersion: string;

    /** Array of compatible API versions */
    apiVersionCompatibleWith: string[];

    // ========== Logging ==========

    /**
     * Logs a message with plugin identification
     * @deprecated Use console.log() instead
     * @param message - Message to log
     * @returns Promise that resolves when log is complete
     *
     * @example
     * ```typescript
     * await console.log('Plugin initialized');
     * // Output: [Risuai Plugin: YourPlugin] Plugin initialized
     * ```
     */
    log(message: string): Promise<void>;

    /** Queues a message in the app. In a chat instance, logs the message to the console. */
    alert(message: string): Promise<void>;

    /** Asks for confirmation in the app. A chat instance always resolves to false. */
    alertConfirm(message: string): Promise<boolean>;

    /** Queues an error in the app. In a chat instance, logs the error to the console. */
    alertError(message: string): Promise<void>;

    // ========== Container Management ==========

    /**
     * Shows the plugin's iframe container
     * @param mode - Display mode (currently only 'fullscreen')
     * @returns Promise that resolves when container is shown
     *
     * @example
     * ```typescript
     * await risuai.showContainer('fullscreen');
     *
     * // Build UI in your iframe
     * document.body.innerHTML = '<h1>My Plugin UI</h1>';
     * ```
     */
    showContainer(mode: ContainerMode): Promise<void>;

    /**
     * Hides the plugin's iframe container
     * @returns Promise that resolves when container is hidden
     */
    hideContainer(): Promise<void>;

    // ========== DOM Access ==========

    /**
     * Gets the root document for safe DOM access
     * @returns The main document wrapper, or null if permission is denied or this is a chat instance.
     *
     * @example
     * ```typescript
     * const doc = await risuai.getRootDocument();
     * const element = await doc?.querySelector('.chat-container');
     * ```
     */
    getRootDocument(): Promise<SafeDocument | null>;

    /**
     * Creates a mutation observer for monitoring DOM changes
     * @param callback - Callback function for mutations
     * @returns Promise resolving to SafeMutationObserver instance
     */
    createMutationObserver(callback: SafeMutationCallback): Promise<SafeMutationObserver>;

    // ========== Character APIs ==========

    /**
     * Gets the current character, retaining instance-bound read tokens under a shared byte budget.
     * A chat-bound hook uses its target character and reports its chat as `chatPage`. Outside a hook,
     * a chat instance uses its fixed chat and the main instance follows the tab selection.
     * Chats include readable, read-only `memos`, the person's own notes (see getChatFromIndex).
     * @returns Current character object, or null without the `db` permission
     *
     * @example
     * ```typescript
     * const char = await risuai.getCharacter();
     * if (char) console.log(`Current character: ${char.name}`);
     * ```
     */
    getCharacter(): Promise<PluginRead<any>|null>;

    /**
     * Sets the current character. Its chats use the same read-baseline rules as setChatToIndex.
     * Writes never change a chat's `memos`; chats a plugin creates start without memos.
     * @param character - Character object to set
     *
     * @example
     * ```typescript
     * const char = await risuai.getCharacter();
     * char.name = 'New Name';
     * await risuai.setCharacter(char);
     * ```
     * Read-only transform/display continuations warn and return undefined without writing or throwing.
     * Requires the `dbWrite` permission; the write is skipped if the user declines.
     */
    setCharacter(character: any): Promise<void>;
    setCharacter(character: any, options: PluginWriteOptions): Promise<PluginWriteResult | void>;

    /**
     * @deprecated Use getCharacter() instead
     */
    getChar(): Promise<PluginRead<any>|null>;

    /**
     * @deprecated Use setCharacter() instead
     * Read-only transform/display continuations warn and return undefined without writing or throwing.
     * Requires the `dbWrite` permission; the write is skipped if the user declines.
     */
    setChar(character: any): Promise<void>;
    setChar(character: any, options: PluginWriteOptions): Promise<PluginWriteResult | void>;

    /**
     * Gets a character by index, retaining instance-bound read tokens under a shared byte budget.
     * Chats include readable, read-only `memos`, the person's own notes (see getChatFromIndex).
     * Character indexes skip archived group chats. An index saved before groups were archived may
     * now name another character. Re-resolve it by chaId before use.
     * @param index - Character index
     * @returns Character object, or null if not found or without the `db` permission
     */
    getCharacterFromIndex(index: number): Promise<PluginRead<any>|null>;

    /**
     * Saves a character at a specific index. Its `chats` use the same read-baseline rules as
     * setChatToIndex. New chats can supply a new id or leave it unset. If an id from the plugin's
     * read is now gone, the write reports `chat.<id>.deleted` for that chat. Omitted chats keep their
     * slots. Plugins cannot delete chats. `chatPage` selects an active chat from the supplied list in
     * this tab only. A supplied chaId must match the captured character.
     * Writes never change a chat's `memos`; chats a plugin creates start without memos.
     * @param index - Character index
     * @param character - Character object to save
     * Read-only transform/display continuations warn and return undefined without writing or throwing.
     * Requires the `dbWrite` permission; the write is skipped if the user declines.
     */
    setCharacterToIndex(index: number, character: any): Promise<void>;
    setCharacterToIndex(index: number, character: any, options: PluginWriteOptions): Promise<PluginWriteResult | void>;

    /**
     * Gets a chat by index, retaining an instance-bound read token under a shared byte budget.
     * `memos` holds the person's own notes: `{ [id]: { text, messageIds?, createdAt, updatedAt, pinned? } }`.
     * It is readable and read-only: writes never change it, and chats a plugin creates start without memos.
     * @param characterIndex - Character index
     * @param chatIndex - Chat index
     * @returns Chat object, or null if not found or without the `db` permission
     */
    getChatFromIndex(characterIndex: number, chatIndex: number): Promise<PluginRead<any>|null>;

    /**
     * Parses Risu CBS macros for the active hook's character and chat, with its captured presets and persona.
     * Outside a chat-bound hook, a chat instance uses its fixed chat and the main instance uses the
     * tab selection at call time. A missing target rejects the call.
     * Set processRegex to also run the editprocess script pipeline after CBS parsing.
     * The pipeline runs on the server (regex scripts and Lua; it writes nothing to the chat)
     * with the tab's plugin editprocess handlers between its two calls; for a chat not yet
     * saved on the server it is skipped and the CBS-parsed text is returned.
     * @param text - Text containing CBS macros
     * @param options - Parser context options
     * @returns Parsed text, or the text unchanged without the `db` permission
     *
     * @example
     * ```typescript
     * const text = await risuai.parseRisuChat('Hello, {{user}}', {
     *   role: 'user',
     *   processRegex: true,
     * });
     * ```
     */
    parseRisuChat(text: string, options?: {
        /** Existing message index used by chat-aware CBS macros. Defaults to -1. */
        messageIndex?: number;
        /** Message role used by role-aware CBS macros. */
        role?: string;
        /**
         * Run the editprocess script pipeline after CBS parsing (on the server, with the
         * plugin handlers; skipped for a chat not yet saved on the server).
         */
        processRegex?: boolean;
        /**
         * Enable chat variable writes from CBS macros. Needs the `dbWrite` permission too; forced off
         * without it and in read-only transform/display continuations.
         */
        runVar?: boolean;
        /** Remove unresolved variable macros. */
        rmVar?: boolean;
        /** Use tokenizer-accurate parsing behavior where supported. */
        tokenizeAccurate?: boolean;
        /** Additional CBS condition flags. */
        cbsConditions?: {
            firstmsg?: boolean;
            chatRole?: string;
        };
    }): Promise<string>;
    

    /**
     * Saves the captured chat identity using its __risuReadToken (or options.readToken).
     * Changed fields are compared with the immutable read; conflicts keep the current value.
     * Successful writes consume their tokens. Missing, consumed, evicted, foreign, and unloaded
     * tokens cannot authorize existing-record writes. Plugin Settings can allow legacy unsafe
     * fallback for this plugin; a mismatched chat.id is always refused.
     * Reordering messages after the chat changed drops the reorder with a console warning.
     * Skipped (with a console warning) when it changes the message a reply is being generated into.
     * The chat's `memos` (the person's own notes) is read-only; writes never change or remove it.
     * @param characterIndex - Character index
     * @param chatIndex - Chat index
     * @param chat - Chat object to save
     * Read-only transform/display continuations warn and return undefined without writing or throwing.
     * Requires the `dbWrite` permission; the write is skipped if the user declines.
     */
    setChatToIndex(characterIndex: number, chatIndex: number, chat: any): Promise<void>;
    setChatToIndex(characterIndex: number, chatIndex: number, chat: any, options: PluginWriteOptions): Promise<PluginWriteResult | void>;

    /**
     * Gets the current character index
     * @returns Current character index
     */
    getCurrentCharacterIndex(): Promise<number>;

    /**
     * Gets the current chat index
     * @returns Current chat index
     */
    getCurrentChatIndex: () => Promise<number>;

    /**
     * Gets raw lorebook entries for the current character, the
     * current chat, and currently active modules.
     *
     * This does not apply lorebook activation or token budget filtering.
     *
     * @returns Raw lorebook entries from the current character/chat/module sources; empty without the
     * `db` permission
     */
    getCurrentLorebookEntries(): Promise<any[]>;

    // ========== Storage APIs ==========

    /** Plugin-specific storage (syncs with save files) */
    pluginStorage: PluginStorage;

    /** Device-specific storage (shared between plugins) */
    safeLocalStorage: SafeLocalStorage;

    /**
     * Gets a storage instance shared between plugins, saved on the server (plain JSON values only)
     * @returns SafeLocalPluginStorage instance
     *
     * @example
     * ```typescript
     * const storage = await risuai.getLocalPluginStorage();
     * await storage.setItem('myKey', { data: 'value' });
     * const value = await storage.getItem('myKey');
     * ```
     */
    getLocalPluginStorage(): Promise<SafeLocalPluginStorage>;

    /**
     * Gets a plugin argument value
     * @param key - Argument key (defined in plugin metadata)
     * @returns Argument value
     *
     * @example
     * ```typescript
     * // In metadata: //@arg api_key string Your API key
     * const apiKey = await risuai.getArgument('api_key');
     * ```
     */
    getArgument(key: string): Promise<string | number | undefined>;

    /**
     * Sets this plugin's own argument value; allowed in read-only transform/display continuations.
     * @param key - Argument key
     * @param value - Value to set
     */
    setArgument(key: string, value: string | number): Promise<void>;

    /**
     * @deprecated Use getArgument() instead. Restricted to this plugin's own `<pluginName>::<key>` arguments; cross-plugin keys warn and return `undefined`.
     */
    getArg(arg: string): Promise<string | number | undefined>;

    /**
     * @deprecated Use setArgument() instead. Restricted to this plugin's own `<pluginName>::<key>` arguments; cross-plugin keys warn and return `undefined` without writing or throwing.
     */
    setArg(arg: string, value: string | number): Promise<void>;

    // ========== Database APIs ==========

    /** Gets held chat summaries, including a last message preview when available. */
    getDatabase(includeOnly: string[] | 'all' | undefined, options: { chats: "summaries" }): Promise<DatabaseSubsetWithChatSummaries | null>;

    /**
     * Gets the database with limited access
     * Full chats include readable, read-only `memos`, the person's own notes (see getChatFromIndex).
     * @param includeOnly - Array of keys to include or 'all' for all allowed keys. defaults to 'all'.
     * @param options - chats defaults to "full". "summaries" replaces characters' chats and chatPage
     * with chatSummaries from this tab, without reading, flushing, pinning or loading chats, even
     * inside hooks. Other fields, including derived lastInteraction and hook preset scoping, are unchanged.
     * @returns DatabaseSubset object (limited to allowed keys) or null if consent not given
     * @throws Error for a non-object options value or an unsupported chats value.
     *
     * Allowed keys: characters, modules, enabledModules, moduleIntergration,
     * personas, plugins, pluginCustomStorage, temperature, askRemoval,
     * maxContext, maxResponse, frequencyPenalty, PresensePenalty, theme,
     * textTheme, lineHeight, seperateModelsForAxModels, seperateModels,
     * customCSS, guiHTML, colorSchemeName, characterOrder, selectedPersona
     *
     * The settings of other plugins are left out: their `realArg` is empty, and
     * `pluginCustomStorage._ownedPluginStorage` holds only your entries. Handing both back changes nothing of theirs.
     *
     * Prefer explicit keys with chats: "summaries", getChats() for a page, or getCharacter()
     * for the current character. The default copies every active chat of every visible character; a chat
     * in the Trash is left out.
     * 
     * @example
     * ```typescript
     * const db = await risuai.getDatabase(["characters"], { chats: "summaries" });
     * if(db) {
     *   console.log(db.characters);
     * }
     * ```
     */
    getDatabase(includeOnly?: string[]|'all', options?: { chats?: "full" | "summaries" }): Promise<DatabaseSubset|null>;

    /**
     * Gets a character's active chats in member order, in the same shape as getDatabase's full chats.
     * `memos` holds the person's own notes: `{ [id]: { text, messageIds?, createdAt, updatedAt, pinned? } }`.
     * It is readable and read-only: writes never change it, and chats a plugin creates start without memos.
     * Requires the same database access consent; returns null without it or when chaId is unknown
     * (including an archived group or a character deleted during the call).
     * @param chaId - Stable character id.
     * @param options - offset defaults to 0, limit to all remaining chats. Both must be non-negative
     * safe integers when supplied. An empty page does not read chats.
     * @returns The page and total member count. Loaded chats reflect this tab; unloaded chats are
     * detached server copies using the same reuse cache as getDatabase. Only the page's unloaded
     * chats are read normally; hooks and fallback reads load the character's chats first.
     * @throws Error for an invalid offset or limit.
     */
    getChats(chaId: string, options?: { offset?: number; limit?: number }): Promise<{ chats: PluginRead<any>[]; total: number }|null>;

    /**
     * Sets the database (lightweight save). Existing characters and chats require their read tokens.
     * Omitted characters remain intact unless the user enables legacy unsafe writes for this plugin.
     * Summary read tokens authorize character fields only; chat/message writes require full reads.
     * `selectedPersona` is an index into `personas` (applied after `personas` when both are given)
     * and changes only this client's selection; `personas` is normalized (never empty, every entry
     * with an id and string name, icon, personaPrompt, and note).
     * Model roots follow the slot/profile rules in DatabaseSubset. Inside a hook they use its
     * captured model preset. A refused key warns and keeps its old value; other keys still apply.
     * Individual custom keys override `pluginCustomStorage` in the same call. To add, change or
     * remove reserved namespace entries, update the object returned by `getDatabase(["pluginCustomStorage"])`
     * and pass the same object back. Spreading it loses the required storage revision.
     * Settings and lists in an object from getDatabase() (or a spread copy) are compared with that read. Keys you did
     * not change keep their current value, and `personas` and `modules` merge by id. A key both sides changed keeps the
     * current value and appears in `conflicts`. Preset settings go back to the presets they were read from.
     * The `plugins` property is ignored.
     * Both database setters preserve archived groups. A group entry or a group chaId refuses the characters key.
     * Existing characters with chats omitted or undefined keep their chats without loading them.
     * chatSummaries is ignored by character setters and never saved in a character record.
     * Writes never change a chat's `memos`; chats a plugin creates start without memos.
     * @param db - DatabaseSubset object to save
     * In a read-only transform/display continuation the entire call warns and returns undefined,
     * without writing or throwing, including custom keys. Use pluginStorage for plugin-private data.
     * Requires the `dbWrite` permission; the write is skipped if the user declines.
     */
    setDatabaseLite(db: Omit<DatabaseSubset, "plugins">): Promise<void>;
    setDatabaseLite(db: Omit<DatabaseSubset, "plugins">, options: PluginWriteOptions): Promise<PluginWriteResult | void>;

    /**
     * Sets the database (full save with sync)
     * Model roots and per-key refusals follow the same rules as setDatabaseLite().
     * Omitted/undefined chats, chatSummaries, and read-only memos follow the same rules as setDatabaseLite().
     * In `plugins`, only API 3.0 plugins that are new or whose script changed are applied, each
     * after the user confirms. Removing or reordering plugins and changes that only enable or
     * disable them are ignored.
     * @param db - DatabaseSubset object to save
     * In a read-only transform/display continuation the entire call warns and returns undefined,
     * without writing or throwing, including custom keys. Use pluginStorage for plugin-private data.
     * Requires the `dbWrite` permission; the write is skipped if the user declines.
     */
    setDatabase(db: DatabaseSubset): Promise<void>;
    setDatabase(db: DatabaseSubset, options: PluginWriteOptions): Promise<PluginWriteResult | void>;

    // ========== Color Scheme APIs ==========

    /**
     * Select a preset or use 'custom' for the saved custom scheme. Unknown names leave the scheme unchanged.
     * Presets are 'default', 'dark', 'light', 'cherry', 'galaxy', 'nature', 'ocean', 'aurora', 'twilight',
     * 'realblack', 'monokai-light', 'monokai-black', 'sky-light', 'sage-light', 'lavender-light', 'slate-light' and 'lite'.
     * @param name - Color scheme name
     * Read-only transform/display continuations warn and return undefined without writing or throwing.
     */
    changeColorScheme(name: string): Promise<void>;

    /**
     * Apply a custom color scheme. Automatically sets colorSchemeName to 'custom'.
     * @param scheme - ColorScheme object with all color values
     * Read-only transform/display continuations warn and return undefined without writing or throwing.
     */
    setColorScheme(scheme: ColorScheme): Promise<void>;

    /**
     * Get the current color scheme name and values.
     * @returns Object with name and scheme
     */
    getColorScheme(): Promise<{ name: string; scheme: ColorScheme }>;

    // ========== Text Theme APIs ==========

    /**
     * Change to a preset text theme.
     * @param name - 'standard' | 'highcontrast'
     * Read-only transform/display continuations warn and return undefined without writing or throwing.
     */
    changeTextTheme(name: string): Promise<void>;

    /**
     * Apply a custom text theme. Automatically sets textTheme to 'custom'.
     * @param theme - CustomTextTheme object with all font color values
     * Read-only transform/display continuations warn and return undefined without writing or throwing.
     */
    setCustomTextTheme(theme: CustomTextTheme): Promise<void>;

    /**
     * Get the current text theme name and custom theme values.
     * @returns Object with name and customTheme
     */
    getTextTheme(): Promise<{ name: string; customTheme: CustomTextTheme }>;

    // ========== Network APIs ==========

    /** @deprecated Use nativeFetch. Returns the buffered globalFetch result, not a Response. */
    risuFetch(url: string, options?: {
        plainFetchForce?: boolean;
        plainFetchDeforce?: boolean;
        body?: any;
        headers?: { [key: string]: string };
        rawResponse?: boolean;
        method?: 'POST' | 'GET';
        abortSignal?: AbortSignal;
        useRisuToken?: boolean;
        chatId?: string;
        interceptor?: string;
        requestTimeoutMs?: number;
        networkRoute?: 'auto' | 'local_network';
    }): Promise<{ ok: boolean; data: any; headers: { [key: string]: string }; status: number }>;

    /**
     * Makes a native fetch request; omitted options or {} make a GET.
     * Only method, headers, body, and signal are honored. GET/HEAD reject a body.
     * Sandbox headers: a record or [name, value][] pairs (not Headers).
     * Sandbox bodies: string, ArrayBuffer, ArrayBufferView, or Blob; null/undefined means no body.
     * FormData, URLSearchParams, and streams cannot cross the sandbox bridge.
     * Strings default to text/plain;charset=UTF-8 and Blob to its nonempty type unless Content-Type is set.
     * @param url - Request URL
     * @param options - Supported fetch options; signal cancels the request
     * @returns Response promise
     */
    nativeFetch(url: string, options?: RequestInit): Promise<Response>;

    /**
     * Not implemented in this fork. The host only logs a warning and stores nothing.
     * `nativeFetch` does not support `{ secretHeader }`, so the secret header is not sent.
     */
    saveSecretHeader(key: string, value: string|string[]): Promise<void>;

    // ========== UI Registration ==========

    /**
     * Registers a settings menu item.
     * If `id` is provided and a setting with that ID already exists, it will be replaced in-place (preserving position).
     *
     * @param name - Display name
     * @param callback - Callback function when clicked
     * @param icon - Icon content (HTML or image URL)
     * @param iconType - Icon type ('html', 'img', or 'none')
     * @param id - Optional stable ID. If omitted, a UUID is generated. If provided and already registered, the existing entry is replaced in-place.
     *
     * @example
     * ```typescript
     * await risuai.registerSetting(
     *   'My Plugin Settings',
     *   async () => {
     *     risuai.showContainer('fullscreen');
     *     // Build settings UI...
     *   },
     *   '⚙️',
     *   'html',
     *   'my-plugin-settings'
     * );
     * ```
     */
    registerSetting(
        name: string,
        callback: () => void | Promise<void>,
        icon?: string,
        iconType?: IconType,
        id?: string
    ): Promise<UIPartResponse>;


    /**
     * Registers a floating action button.
     * If `id` is provided and a button with that ID already exists, it will be replaced in-place (preserving position).
     * When replacing, the button stays in its original location store regardless of the `location` parameter.
     *
     * @param arg - Button configuration
     * @param arg.name - Display name
     * @param arg.icon - Icon content (HTML or image URL)
     * @param arg.iconType - Icon type ('html', 'img', or 'none')
     * @param arg.location - Button location ('action', 'chat', or 'hamburger'). Ignored when replacing an existing button.
     * @param arg.id - Optional stable ID. If omitted, a UUID is generated. If provided and already registered, the existing button is replaced in-place.
     * @param callback - Callback function when clicked
     *
     * @example
     * ```typescript
     * // First registration
     * await risuai.registerButton({
     *   name: 'My Action',
     *   icon: '🔥',
     *   iconType: 'html',
     *   location: 'action',
     *   id: 'my-plugin-action'
     * }, async () => {
     *     console.log('Action button clicked!');
     * });
     *
     * // Later: replace in-place (position preserved)
     * await risuai.registerButton({
     *   name: 'Updated Action',
     *   icon: '✨',
     *   iconType: 'html',
     *   id: 'my-plugin-action'
     * }, async () => {
     *     console.log('Updated!');
     * });
     * ```
     */
    registerButton(arg:  {
        name: string,
        icon: string,
        iconType: 'html'|'img'|'none',
        location?: 'action'|'chat'|'hamburger',
        id?: string
    }, callback: () => void): Promise<UIPartResponse>;

    /**
     * Unregisters a UI part
     * @param id - UI part ID returned during registration
     */
    unregisterUIPart(id: string): Promise<void>;

    /**
     * Sets sanitized chat-panel HTML; null or an empty string removes the panel. HTML that carries a
     * `style` element asks for the `globalStyle` permission first, since its rules reach the whole app:
     * when it is declined the panel is shown without its `style` elements. Of calls for one panel id
     * (a removal, or another plugin's call for that id, included), the latest wins, also over one
     * still waiting for that answer. Files from another server stay closed until the user allows the
     * server. The panel is drawn again then.
     */
    setChatPanel(content: string | null, options?: { id?: string; className?: string }): Promise<UIPartResponse>;

    // ========== MCP APIs ==========

    /**
     * Registers a custom MCP (Model Context Protocol) module. Both callbacks run with the invoking
     * chat's context (job targets or the browser request's captured chat and presets).
     * Automatically unregistered on unload unless another client replaced the identifier.
     * @param arg - MCP module configuration
     * @param arg.identifier - Unique identifier (must start with 'plugin:')
     * @param arg.name - Display name of the MCP module
     * @param arg.version - Version string
     * @param arg.description - Description of the MCP module
     * @param getToolList - Function that returns the list of available tools
     * @param callTool - Function that handles tool invocations
     *
     * @example
     * ```typescript
     * await risuai.registerMCP(
     *   {
     *     identifier: 'plugin:my-tools',
     *     name: 'My Tools',
     *     version: '1.0.0',
     *     description: 'Custom tools for my plugin'
     *   },
     *   async () => [{
     *     name: 'hello',
     *     description: 'Says hello',
     *     inputSchema: { type: 'object', properties: { name: { type: 'string' } } }
     *   }],
     *   async (toolName, content) => [{
     *     type: 'text',
     *     text: `Hello, ${content.name}!`
     *   }]
     * );
     * ```
     */
    registerMCP(
        arg: {
            identifier: string;
            name: string;
            version: string;
            description: string;
        },
        getToolList: () => Promise<MCPToolDef[]>,
        callTool: (toolName: string, content: any) => Promise<MCPToolCallContent[]>
    ): Promise<void>;

    /**
     * Unregisters a previously registered MCP module
     * @param identifier - The identifier used when registering the MCP module
     *
     * @example
     * ```typescript
     * await risuai.unregisterMCP('plugin:my-tools');
     * ```
     */
    unregisterMCP(identifier: string): Promise<void>;

    // ========== Provider APIs ==========

    /**
     * Adds a custom AI provider
     * @param name - Provider name
     * @param func - Provider function
     * @param options - Provider options
     *
     * @example
     * ```typescript
     * await risuai.addProvider(
     *   'MyProvider',
     *   async (args, abortSignal) => {
     *     const response = await risuai.nativeFetch('https://api.example.com/chat', {
     *       method: 'POST',
     *       body: JSON.stringify({
     *         messages: args.prompt_chat,
     *         temperature: args.temperature
     *       }),
     *       signal: abortSignal
     *     });
     *     const data = await response.json();
     *     return {
     *       success: true,
     *       content: data.message
     *     };
     *   }
     * );
     * ```
     */
    addProvider(
        name: string,
        func: ProviderFunction,
        options?: ProviderOptions
    ): Promise<void>;

    // ========== TTS Hooks ==========

    /**
     * Registers a preprocessor that runs before every TTS synthesis.
     * The hook may transform the text or abort playback by returning `{ skip: true }`.
     *
     * Multiple preprocessors run sequentially in registration order — each hook
     * receives the previous hook's output. If a hook throws, its result is
     * discarded and the next hook runs.
     *
     * Hooks use the shared 60-second callback allowance. A timed-out result is
     * discarded and the next hook runs; the hook itself is not cancelled.
     *
     * Applies to all providers (including 'webspeech'). Auto-unregistered when the plugin unloads.
     * Requires the `replacer` permission; nothing is registered if the user declines.
     *
     * @example
     * ```typescript
     * await risuai.addTTSPreprocessor(async (ctx) => {
     *   if (ctx.ttsMode !== 'openai') return;
     *   return { text: ctx.text.replaceAll('*', '') };
     * });
     * ```
     */
    addTTSPreprocessor(
        func: (ctx: BeforeTTSContext) => Promise<BeforeTTSResult | void> | BeforeTTSResult | void,
    ): Promise<void>;

    /**
     * Registers a postprocessor that runs after synthesis, just before playback.
     * The hook receives the raw encoded audio bytes and may return replacement
     * audio (with optional new mimeType) or `{ skip: true }` to suppress playback.
     *
     * Permission, sequential pipeline and timeout semantics identical to `addTTSPreprocessor`.
     * Timed-out hooks should self-manage cancellation of their audio work.
     *
     * Skipped for the 'webspeech' provider (browser-native synthesis does not
     * produce an audio buffer) and the 'vits' provider (uses a separate playback
     * path that does not flow through the shared helper).
     *
     * @example
     * ```typescript
     * await risuai.addTTSPostprocessor(async (ctx) => {
     *   const audioBuffer = await new AudioContext().decodeAudioData(ctx.audio);
     *   // ... analyse / normalize / re-encode ...
     *   return { audio: normalizedBytes, mimeType: 'audio/wav' };
     * });
     * ```
     */
    addTTSPostprocessor(
        func: (ctx: AfterTTSContext) => Promise<AfterTTSResult | void> | AfterTTSResult | void,
    ): Promise<void>;

    // ========== Script Handlers ==========

    /**
     * Adds a script handler for text processing.
     * Tab-side editdisplay/editprocess transform continuations are read-only: durable-data setters
     * warn and return undefined without writing or throwing; sendChat returns false, saveAsset
     * returns "", createInlay returns null, and parseRisuChat forces runVar off. Plugin storage and this plugin's own
     * arguments remain writable. Job-callback hooks keep their normal write behavior, but an
     * overlapping transform on the same plugin instance conservatively refuses their writes too.
     * Requires the `replacer` permission; nothing is registered if the user declines.
     * @param mode - Handler mode
     * @param func - Handler function
     *
     * Modes:
     * - 'display': Modify text before displaying to user
     * - 'output': Transform the completed model reply, after streaming if enabled
     * - 'input': Modify user input
     * - 'process': Process text during generation
     *
     * @example
     * ```typescript
     * await risuai.addRisuScriptHandler('display', async (text) => {
     *   return text.toUpperCase();
     * });
     * ```
     */
    addRisuScriptHandler(
        mode: ScriptMode,
        func: (content: string) => string | null | undefined | Promise<string | null | undefined>
    ): Promise<void>;

    /**
     * Removes a script handler
     * @param mode - Handler mode
     * @param func - Handler function to remove
     */
    removeRisuScriptHandler(
        mode: ScriptMode,
        func: (content: string) => string | null | undefined | Promise<string | null | undefined>
    ): Promise<void>;

    // ========== Replacers ==========

    /**
     * Adds a replacer for modifying messages
     * @param type - Replacer type
     * @param func - Replacer function
     *
     * Types:
     * - 'beforeRequest': Modify messages before sending to AI
     * - 'afterRequest': Modify response after receiving from AI
     *
     * @example
     * ```typescript
     * // Modify messages before sending
     * await risuai.addRisuReplacer('beforeRequest', async (messages, type) => {
     *   return messages.map(msg => ({
     *     ...msg,
     *     content: msg.content + ' [Enhanced]'
     *   }));
     * });
     *
     * // Modify response after receiving
     * await risuai.addRisuReplacer('afterRequest', async (content, type) => {
     *   return content.replace(/bad/gi, '***');
     * });
     * ```
     */
    addRisuReplacer(
        type: 'beforeRequest',
        func: (messages: OpenAIChat[], type: string) => OpenAIChat[] | Promise<OpenAIChat[]>
    ): Promise<void>;
    addRisuReplacer(
        type: 'afterRequest',
        func: (content: string, type: string) => string | Promise<string>
    ): Promise<void>;

    /**
     * Removes a replacer
     * @param type - Replacer type
     * @param func - Replacer function to remove
     */
    removeRisuReplacer(
        type: ReplacerType,
        func: Function
    ): Promise<void>;

    // ========== Chat Listeners ==========

    /**
     * Adds a listener that fires after a model output has been processed and
     * committed to the chat.
     *
     * The listener runs once per output event after streaming completes, after the
     * existing Lua `output` trigger has finished, and after host-side output
     * transformations such as inlay screen processing have been written to the chat.
     * The host awaits each listener in order. Each gets a fresh snapshot reflecting
     * saves awaited by earlier listeners. A slow listener delays the remaining chat flow.
     * To run background work without blocking, start an async function without
     * awaiting it inside the listener.
     *
     * The listener receives plain snapshots of `char` and the committed chat,
     * matching the convention of `getCharacterFromIndex` / `getChatFromIndex`.
     * Mutations to those snapshots do not propagate back to the host. To persist
     * changes from background work, use `characterIndex`, `chatIndex`, and
     * `messageIndex` with APIs such as `setChatToIndex`. If you need to merge with
     * changes saved by another listener, read the latest chat with `getChatFromIndex`
     * before saving.
     *
     * Archived owners and speakers are skipped. Character indexes count only visible characters.
     * The `characterIndex` and `chatIndex` are the generated chat's positions right
     * before this listener is called (resolved from its ids, again for each
     * listener), so background work can locate
     * the original chat even if the user navigates elsewhere; a later reorder or
     * deletion of characters or chats moves them, so resolve again (for example by
     * `chat.id`) before writing back after long-running work. `messageIndex` is resolved against the provided chat snapshot and
     * points to the model output message when it is still present. It may be -1 if a
     * Lua output trigger or host-side output processing removed that message.
     *
     * Modes:
     * - 'output': fires after an AI message is appended to or updated in the chat
     *
     * @param mode - Listener mode
     * @param func - Listener function. Receives the current character, chat, and generated message index.
     *
     * @example
     * ```typescript
     * await risuai.addRisuChatListener('output', async ({ chat, messageIndex }) => {
     *   const message = chat.message[messageIndex];
     *   if (!message) return;
     *   console.log('Model said:', message.data);
     * });
     * ```
     */
    addRisuChatListener(
        mode: 'output',
        func: (arg: ChatOutputListenerArg) => void | Promise<void>
    ): Promise<void>;

    /**
     * Removes a chat listener.
     * @param mode - Listener mode
     * @param func - Listener function to remove
     */
    removeRisuChatListener(
        mode: 'output',
        func: (arg: ChatOutputListenerArg) => void | Promise<void>
    ): Promise<void>;

    // ========== Body Interceptors ==========

    /**
     * Registers a body interceptor that can read and replace HTTP request bodies on LLM requests.
     * Sensitive fields like API keys are excluded from the body passed to the callback.
     * Requires 'replacer' permission.
     *
     * @param callback - Function that receives the request body and request type, and returns the modified body
     * @returns Object with an `id` for later unregistration, or null if permission was denied
     *
     * @example
     * ```typescript
     * const interceptor = await risuai.registerBodyIntercepter(async (body, type) => {
     *   body.temperature = 0.5;
     *   return body;
     * });
     *
     * // Later, unregister:
     * if (interceptor) {
     *   await risuai.unregisterBodyIntercepter(interceptor.id);
     * }
     * ```
     */
    registerBodyIntercepter(
        callback: (body: any, type: string) => any
    ): Promise<{ id: string } | null>;

    /**
     * Unregisters a previously registered body interceptor
     * @param id - The interceptor ID returned by registerBodyIntercepter
     *
     * @example
     * ```typescript
     * await risuai.unregisterBodyIntercepter(interceptor.id);
     * ```
     */
    unregisterBodyIntercepter(id: string): Promise<void>;

    // ========== Asset Management ==========

    /**
     * Reads an image asset. The call rejects if the filename contains a slash or backslash.
     * @param path - Required filename, optionally prefixed with `assets/`
     * @returns Image bytes, or null for a missing or empty asset
     */
    readImage(path: string): Promise<Uint8Array | null>;

    /**
     * Reads an inlay asset (image / audio / video / signature) attached by the
     * user in chat, by its UUID. The UUID can be extracted from raw message
     * text via the `{{inlayed::<uuid>}}` placeholder
     * (`getChatFromIndex(...).message[i].data`).
     *
     * Requires `inlay` permission. Returns `null` if access is denied or the asset is missing.
     *
     * @param id - Inlay UUID
     * @returns Asset with stored signature text or a base64 media data URI, or `null`
     *
     * @example
     * ```typescript
     * const m = rawMessageData.match(/\{\{inlayed::([a-f0-9-]+)\}\}/i);
     * if (m) {
     *     const inlay = await risuai.readInlay(m[1]);
     *     // inlay.data === "data:image/png;base64,iVBORw0..."
     *     // inlay.ext  === "png"
     *     // inlay.type === "image"
     * }
     * ```
     */
    readInlay(id: string): Promise<InlayAssetForPlugin | null>;

    /**
     * Creates an image inlay for use in chat text as `{{inlay::<id>}}`. The host
     * decodes and stores it using the configured inlay image format (PNG by default)
     * at most 1024 × 1024 total pixels.
     *
     * The server deletes an inlay that nothing names, by default after seven days. Keep the marker in
     * text saved on the server, such as a message, or the id in `pluginStorage`,
     * `getLocalPluginStorage()` or a chat variable.
     *
     * @param data - JPEG, PNG, GIF, WebP, AVIF, or BMP bytes or a complete base64 image data URL.
     * The decoded input may be up to 32 MiB. The sandbox transfers and detaches a
     * Uint8Array's buffer, so pass a copy if you still need the bytes.
     * @param options - `name` labels the inlay in the explorer and defaults to its id.
     * It must be a string of at most 200 UTF-16 code units when supplied.
     * @returns The inlay id, or `null` if periodic `inlay` permission is denied or the
     * call occurs in a read-only transform continuation.
     * @throws If the input is invalid or the image cannot be decoded, encoded, or stored.
     */
    createInlay(data: Uint8Array | string, options?: { name?: string }): Promise<string | null>;

    /**
     * Saves an asset
     * @param data - Asset data
     * @returns Saved asset path, or "" in a read-only transform/display continuation (warns, no write or throw).
     */
    saveAsset(data: any): Promise<string>;

    // ========== Plugin Management ==========

    /**
     * Reloads all plugins
     */
    loadPlugins(): Promise<void>;

    /**
     * Returns new or changed API 3.0 plugins that the user approved. Saving the returned entries
     * requires a separate write. In a chat instance or a hook it always returns an empty array.
     */
    installPlugin(plugins: RisuPlugin[]): Promise<RisuPlugin[]>;

    /**
     * Registers an unload function called when plugin is unloaded
     */
    onUnload(func: () => void | Promise<void>): Promise<void>;

    /**
     * Registers a listener told when unsaved storage writes were discarded.
     *
     * Storage writes (`pluginStorage`, `getLocalPluginStorage()`, and the custom keys of
     * `setDatabase`) resolve as soon as they are queued for background saving, not when they are saved. When
     * another tab or device saved a different value under the same key first, this browser's
     * unsaved values are replaced by the saved ones, and every listener is called once with the
     * keys whose value was lost. Writes of different keys from two tabs are both kept and raise
     * nothing. All plugins share one record for merging, but pluginStorage lists only this plugin's
     * own lost keys (without owner prefixes) and legacy lost keys, plus legacy keys exposed by a discarded clear().
     * The listener is removed when the plugin unloads.
     *
     * @example
     * ```typescript
     * await risuai.onStorageDiscarded(async (event) => {
     *     if (event.pluginStorage.includes('settings')) {
     *         settings = await risuai.pluginStorage.getItem('settings');
     *     }
     * });
     * ```
     */
    onStorageDiscarded(listener: (event: StorageDiscardedEvent) => void | Promise<void>): Promise<void>;

    /** Removes a previously registered storage-discard listener by its callback identity. */
    offStorageDiscarded(listener: (event: StorageDiscardedEvent) => void | Promise<void>): Promise<void>;

    /**
     * Gets this tab's fetch logs.
     * @returns Log entries or null if `fetchLogs` permission is denied
     */
    getFetchLogs(): Promise<{
        url: string;
        body: string | undefined;
        status: number | undefined;
        response: string;
    }[]|null>;

    /**
     * Checks and corrects character order in the database
     * Read-only transform/display continuations warn and return undefined without writing or throwing.
     */
    checkCharOrder(): Promise<void>;

    /**
     * Gets runtime information about Risuai environment
     * @returns Object containing apiVersion, platform, and saveMethod
     */
    getRuntimeInfo(): Promise<{
        apiVersion: string;
        platform: string;
        saveMethod: string;
    }>

    /**
     * Requests permission for a specific action
     * @param permission - 'fetchLogs' | 'db' | 'dbWrite' | 'mainDom' | 'replacer' | 'provider' |
     * 'sendChat' | 'inlay' | 'globalStyle' | 'embedding'; any other name answers false without a prompt
     * @returns True if permission granted, false otherwise. A No is remembered: later calls answer false without a
     * prompt until the script changes, or the user resets the permissions or saves the permission list. Inside a
     * hook the call waits 20 seconds at most, then answers false. The question stays open for the next call
     */
    requestPluginPermission(permission: string): Promise<boolean>;

    /**
     * Unwraps a SafeClassArray into a standard array
     * @param safeArray - The SafeClassArray to unwrap
     * @returns Standard array of items
     */
    unwarpSafeArray<T>(safeArray: SafeClassArray<T>): Promise<T[]>;

    /**
     * Searches the LLM translation cache for entries whose key contains the given partial key.
     * Only entries made with the current translator preset, languages, and translator note are
     * searched; each key is the translated source text.
     * @param partialKey - A substring to match against cache keys
     * @returns Array of matching cache entries with key and value; empty without the `db` permission
     */
    searchTranslationCache(partialKey: string): Promise<{key: string, value: string}[]>;

    /**
     * Gets a single entry from the LLM translation cache by exact key, as translated with the current
     * translator preset, languages, and translator note
     * @param key - The exact cache key to look up (the source text)
     * @returns The cached translation, or null if not found or without the `db` permission
     */
    getTranslationCache(key: string): Promise<string | null>;

    /**
     * Registers a listener for a named plugin channel (IPC between plugins).
     * @param channelName - The channel name to listen on (scoped to this plugin)
     * @param callback - Function to call when a message is received on this channel
     * @remarks This API is subject to change. API might be changed, deprecated, or removed in the future without prior notice.
     */
    addPluginChannelListener(channelName: string, callback: Function): Promise<void>;

    /**
     * Sends a message to another plugin's named channel (IPC between plugins).
     * @param pluginName - The internal name of the target plugin
     * @param channelName - The channel name to post to
     * @param message - The message payload to send
     * @remarks This API is subject to change. API might be changed, deprecated, or removed in the future without prior notice.
     */
    postPluginChannelMessage(pluginName: string, channelName: string, message: any): Promise<void>;

    // ========== Model Requesters ==========

    /**
     * Runs a request through a specified LLM model with given messages and options.
     * @param options - Options for the LLM request
     * @param options.messages - Array of chat messages to send to the model. Files in `multimodals` must be
     *   data (`{ type: 'image', base64: 'data:image/png;base64,...' }`); a web address rejects the call
     * @param options.staticModel - Optional static model name to use (e.g., 'gpt-4')
     * @param options.mode - Request mode
     * @param options.allowPlugins - If true, allow any model with the Plugin format:
     *   plugin-provided `pluginmodel:::` models, the legacy `custom` model, and
     *   reverse-proxy profiles using that format. Default is false to guard against
     *   accidental IPC loops; opting in makes loop avoidance the plugin's responsibility.
     * @param options.abortSignal - Optional AbortSignal. Aborting it cancels the
     *   in-flight request, the same way the chat stop button does. Unloading the
     *   plugin instance also cancels the request.
     * @returns An object with `type` and `result`. Success and failure carry text, `streaming` carries
     * a stream of cumulative response snapshots, and `multiline` carries role/text pairs.
     */
    runLLMModel(options: {
        messages: any[];
        staticModel?: string;
        mode: string;
        allowPlugins?: boolean;
        abortSignal?: AbortSignal;
    }): Promise<PluginModelResponse>;

    /**
     * Sends a chat message as if it were sent by the user, triggering the normal chat processing flow.
     * Read-only transform/display continuations warn and return false without writing or throwing.
     * Targets the hook's chat, the instance's fixed chat or the tab selection, in that order. Throws "A chat is already in
     * progress" while that chat generates or a job callback (a hook or a provider) runs in this tab.
     * @param message - The chat message to send, if string is a blank message, it will trigger the send action without adding a new message.
     * @returns Whether the send ran; false without the permission, or when the send was refused, failed, or stopped.
     */
    sendChat(message: string): Promise<boolean>;

    // ========== Embedding / Similarity Search ==========

    /**
     * Performs a one-shot similarity search: indexes the given documents,
     * then searches for the most similar ones to the query. Documents are not
     * kept between calls; their embeddings are cached, but each call loads them
     * again. For repeated queries against the same document set, use
     * {@link createEmbeddingIndex} instead.
     *
     * Uses the user's embedding model setting, like Lua `similarity`.
     *
     * Requires the `embedding` permission (reconfirmed every 3 days).
     *
     * @param query - The query string to search for
     * @param documents - Array of document strings to index and search against (duplicates are indexed once)
     * @returns Array of `[text, score]` tuples sorted by descending similarity, or empty array if permission denied or unloading
     * @throws Error if `query` is not a string or `documents` is not an array of strings
     */
    similaritySearchScored(query: string, documents: string[]): Promise<[string, number][]>;

    /**
     * Creates a stateful embedding index that persists across multiple calls.
     * Use this when you need to add documents once and search many times.
     *
     * Uses the user's embedding model setting at the time it is created.
     *
     * Requires the `embedding` permission (reconfirmed every 3 days).
     *
     * @returns An {@link EmbeddingIndex} instance, or null if permission denied or unloading
     */
    createEmbeddingIndex(): Promise<EmbeddingIndex | null>;
}

// ============================================================================
// Global Declaration
// ============================================================================

/**
 * Global Risuai API object available in all plugins
 */
declare const risuai: RisuaiPluginAPI;

/**
 * Global Risuai API object available in all plugins, alias for `risuai`
 */
declare const Risuai: RisuaiPluginAPI;
