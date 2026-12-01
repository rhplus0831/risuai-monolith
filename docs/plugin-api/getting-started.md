# Getting Started

Part of the [Risuai Plugin Development Guide](README.md).

## What are Risuai Plugins?

Risuai plugins are JavaScript extensions that can add new features, customize behavior, and integrate with external services. Plugins run in a sandboxed iframe and use the host API to access application data.

## Plugin Structure

### Template

We recommend starting with our TypeScript plugin template for best practices and type safety.

Download and unpack the [TypeScript starter archive](../../public/plugin_start.7z).

If you are using IDE like Visual Studio Code, you can open the template folder directly and start coding with IntelliSense support.

### Initial Setup

In Settings > Plugins, use the **+** button to import a `.js` or `.ts` file. TypeScript imports are transpiled to JavaScript.

For live development in a browser with the File System Access API, choose **Import plugin with hot reload**
from the code menu in Settings > Plugins. The app polls the selected file every 500 ms and re-imports it when it changes.
Regular imports offer a [permission review](lifecycle.md#permissions). Hot reload skips that review.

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

Put metadata at the top of the script, with each header starting in the first column.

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
  //@risu-arg api_key string Your API key {{placeholder::Paste key}}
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
  list the other plugin in each script. For a missing receiver or allowlist entry, the host logs a warning and skips
  delivery. Use `addPluginChannelListener(channelName, callback)` in the receiver. The callback receives the message
  and `{ sender, channel }`. The send resolves without waiting for the receiver to finish.

- **`//@link`** - Add custom links

  ```javascript
  //@link https://example.com/docs Documentation
  //@link https://example.com/support Get Support
  ```

  Use HTTPS URLs. The links appear in the plugin settings UI.

- **`//@update-url`** - URL to check for updates

  ```javascript
  //@update-url https://raw.githubusercontent.com/username/repo/branch/plugin.js
  ```

  Use an absolute HTTPS URL for the latest plugin script. The update checker requests `Range: bytes=0-512` to read
  the version. The full script is fetched when the user chooses to update.

- **`//@version`** - Version of your plugin

  ```javascript
  //@version 1.0.0
  ```

  Required with `//@update-url`. Use a dot-separated numeric version of at least `0.0.1`. The checker compares the
  numeric components. Bump the version for each release and finish the entire header within the first 500 UTF-8 bytes.
