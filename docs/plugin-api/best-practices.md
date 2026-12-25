# Best Practices and Troubleshooting

Part of the [Risuai Plugin Development Guide](README.md).

## Await Calls and Handle Missing Data

Host API calls and methods on host wrappers return promises. Handle a missing value or denied permission before
using the result. In this example, `getCharacter()` can resolve to `undefined` when there is no selection, and to
`null` without the `db` permission.

```javascript
try {
  const character = await Risuai.getCharacter();
  if (character) console.log(character.name);
} catch (error) {
  console.error("Could not read the character:", error.message);
}
```

For lists, request [chat summaries or pages](data.md#database-access). Data reads return copies. To save an edit,
use the appropriate setter and handle its permission and context rules. For example, `setCharacter` requires
`dbWrite` and logs a warning on denial. A [read-only transform](hooks.md#read-only-transform-continuations)
also refuses the write.

## Keep Track of Resources

Use your iframe's DOM to build plugin UI. Main-document access requires `mainDom` and uses wrappers that restrict
attributes to names starting with `x-`. Use `setTextContent` for plain text and `setInnerHTML` for sanitized
markup. Use listener IDs for main-document cleanup.

```javascript
const rootDoc = await Risuai.getRootDocument();
const body = await rootDoc?.querySelector("body");
if (!body) return;

const button = await rootDoc.createElement("button");
await button.setTextContent("Plugin action");
const id = await button.addEventListener("click", () => console.log("Clicked"));
await body.appendChild(button);

await Risuai.onUnload(async () => {
  await button.removeEventListener("click", id);
  await button.remove();
});
```

Read or cancel `nativeFetch` response bodies. Use the supplied signal in [provider requests](network.md#custom-ai-provider)
so pending work can stop when the request is cancelled.

## Choose the Storage Scope

Use `pluginStorage` for per-plugin state that syncs across devices. It accepts JSON data, so you can store an
object directly.

```javascript
await Risuai.pluginStorage.setItem("preferences", { theme: "dark" });
await Risuai.safeLocalStorage.setItem("device_id", "unique-id");
```

`safeLocalStorage` is browser-local and shared by plugins. `getLocalPluginStorage()` is shared and server-backed.
If a value seems to disappear after reload, check whether the user [listed it as an instance-local key](lifecycle.md#chat-instances)
or a [storage conflict discarded the queued write](data.md#when-a-write-is-saved).

## Keep Hooks Bound to Their Chat

Register hooks during startup so a [chat instance](lifecycle.md#chat-instances) can match the main instance.
Await work that needs the hook's target within the hook callback. For detached work, carry character, chat, and
message IDs and re-resolve indexes before writing. A later selection or reorder can change what an index refers to.
