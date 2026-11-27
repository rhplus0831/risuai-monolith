# Getting Started

Part of the [Risuai Plugin Development Guide](README.md).

## What are Risuai Plugins?

Risuai plugins are JavaScript extensions that can add new features, customize behavior, and integrate with external services. Plugins run in a secure, sandboxed environment to protect user data and privacy.

## Plugin Structure

### Template

We recommend starting with our TypeScript plugin template for best practices and type safety.

You can download the TypeScript template from the Risuai app -> Plugin Settings -> </> Menu -> Download plugin template.

If you are using IDE like Visual Studio Code, you can open the template folder directly and start coding with IntelliSense support.

### Initial Setup

You can import your plugin script directly in Risuai app via Plugin Settings -> Import Plugin.

If your browser supports local file access, we recommend the **Hot Reload** feature for a faster development cycle. To use Hot Reload, import the plugin via Plugin Settings -> </> Menu -> Import plugin with hot reload

### Basic Structure

Every plugin starts with metadata comments and a main script:

```javascript
//@name My Awesome Plugin
//@display-name My Awesome Plugin
//@api 3.0
//@arg api_key string Your API key
//@arg max_retries int Maximum retry attempts
//@link https://github.com/yourname/plugin Documentation

// Your plugin code here
(async () => {
  try {
    console.log("Plugin initialized");

    // Your initialization code
  } catch (error) {
    console.log(`Error: ${error.message}`);
  }
})();
```

### Metadata Comments

Metadata comments define your plugin's identity and configuration:
It must be placed at the very top of your plugin script.

#### Required Metadata

- **`//@name`** - Internal plugin name (must be unique)

  ```javascript
  //@name my_plugin
  ```

  We do not recommend changing this after publishing, as it may break existing installations.

- **`//@api`** - API version (use `3.0` for new plugins)
  ```javascript
  //@api 3.0
  ```

#### Optional Metadata

- **`//@display-name`** - User-friendly display name

  ```javascript
  //@display-name My Awesome Plugin
  ```

  Unlike `//@name`, this can be changed freely without breaking installations.

- **`//@risu-arg`** (alias **`//@arg`**) - Define plugin arguments

  ```javascript
  //@risu-arg setting_name string Description of the setting
  //@arg max_items int Maximum number of items
  //@risu-arg api_key string Your API key {{password}} {{placeholder::Paste key}}
  ```

  Syntax: `//@risu-arg <name> <type> <description and optional metadata>` (the alias uses the same syntax).
  Only `int` and `string` are accepted; their initial values are `0` and `""`, respectively. These are fixed defaults:
  metadata does not set the initial value. Argument names are one token.

  `importPlugin` recognizes these headers only at the start of a line. It trims the line and splits on literal spaces
  (`split(" ")`), without collapsing repeated spaces or treating tabs as separators. Use one space between the header,
  name and type. Fewer than three tokens stops import with
  `plugin argument is incorrect, did you put space in argument name?`; any other type stops import with
  `plugin argument type is "<type>", which is an unknown type.`

  Tokens after the type are joined with spaces. The parser removes brace metadata matching
  `/{{(.+?)(::?(.+?))?}}/g`: `{{key}}` stores `"1"`, and `{{key:value}}` or `{{key::value}}` stores the value as a string.
  Later occurrences of a key replace earlier ones. The remaining trimmed text becomes `description`, overriding a
  `{{description::...}}` value when that text is nonempty. Metadata is stored in `argMeta[name]`; without tokens after
  the type, no metadata object is created.

- **`//@allowed-ipc`** - Allow plugin channel communication with named plugins

  ```javascript
  //@allowed-ipc other_plugin another_plugin
  ```

  Values are internal `//@name` names. As with arguments, the header must start the line; the parser trims the line,
  splits on literal spaces, and appends every token after the header to `allowedIPC`. Repeated headers accumulate;
  repeated spaces produce empty entries, tabs do not split values, and commas are not separators. A header without
  a value stops import with `plugin allowed IPC declaration is incorrect, did you put space after //@allowed-ipc?`.

  `Risuai.postPluginChannelMessage(pluginName, channelName, message)` requires both sides to allow each other:
  the receiver's `allowedIPC` must include the sender's internal name, and the sender's must include the receiver's.
  Missing permission on either side logs a warning and returns without delivering the message; a missing receiver also
  warns and returns. With both checks passed, a registered channel listener receives the message and
  `{ sender, channel }`.

- **`//@link`** - Add custom links

  ```javascript
  //@link https://example.com/docs Documentation
  //@link https://example.com/support Get Support
  ```

  The links will appear in the plugin settings UI.

- **`//@update-url`** - URL to check for updates

  ```javascript
  //@update-url https://raw.githubusercontent.com/username/repo/branch/plugin.js
  ```

  Put your plugin's latest raw js file URL here for automatic update checks. The server must support CORS and Range requests. We recommend hosting on GitHub repo and referencing the raw file URL. (e.g. `https://raw.githubusercontent.com/username/repo/branch/plugin.js`).

- **`//@version`** - Version of your plugin

  ```javascript
  //@version 1.0.0
  ```

  Required for update checks. Although other version formats are supported, we recommend using [Semantic Versioning](https://semver.org/) (e.g. `1.0.0`, `2.1.3`).
  This should be updated manually by you whenever you release a new version. Unlike other metadata, it must be near the top of the file, ideally right below the `//@name` and `//@api` metadata, so that the update checker can read it easily.
