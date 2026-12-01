# Risuai Plugin Development Guide

> API 3.0 is the supported plugin API. When importing a script, declare `//@api 3.0`. See the [type declarations](../../src/ts/plugins/apiV3/risuai.d.ts) for the API surface.

API 3.0 plugins run in sandboxed iframes. The global `Risuai` object (also available as `risuai`) exposes the host API.

## Contents

| Page                                                      | Covers                                                                                      |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| [Getting Started](getting-started.md)                     | The plugin template, importing and hot reload, script structure, metadata comments          |
| [Architecture and Core Concepts](architecture.md)         | The iframe sandbox, async host calls, the `Risuai` object                                   |
| [Working with the DOM](dom.md)                            | The two DOM contexts, `SafeElement`, mutation observers, `SafeClassArray`                   |
| [Plugin UI](ui.md)                                        | Iframe UI, settings items, floating action buttons, the chat panel                          |
| [Data Storage](data.md)                                   | Plugin arguments, plugin storage, local storage, database, character and chat access        |
| [Hooks and Transforms](hooks.md)                          | Script handlers, read-only transforms, replacers, chat output listeners, TTS and body hooks |
| [Network, Providers and MCP](network.md)                  | `nativeFetch`, model requests, custom providers, MCP tools, fetch logs                      |
| [Assets, Theming and Utilities](assets-theming.md)        | Assets and inlays, color scheme and text theme, runtime information and helpers             |
| [Lifecycle, Chat Instances and Permissions](lifecycle.md) | Unload cleanup, reloading, per-chat plugin instances, permissions                           |
| [Examples](examples.md)                                   | Complete example plugins                                                                    |
| [Best Practices and Troubleshooting](best-practices.md)   | Recommended patterns and fixes for common problems                                          |

## Migration from API v2.1

API 2.0 and 2.1 plugins no longer install or run. An installed plugin that is not API 3.0 (from an older backup, for example) stays in the plugin list with an "Unsupported API" mark; while it is enabled, the app reports it once per page load (again if its script changes). To port one, declare `//@api 3.0` and move it to the API described in this guide.

**Key differences:**

- Await calls to the host API and methods on host wrappers
- Access through `Risuai` object instead of global functions
- Use iframe `document` for plugin UI. Request the main application DOM with `getRootDocument()`
- SafeElement methods instead of standard HTMLElement
- Main-document event listeners return IDs for removal
- Iframe-based isolation instead of shared document context

## Generating Plugin via LLM

Use the [type declarations](../../src/ts/plugins/apiV3/risuai.d.ts) as a reference for plugin code, along with the relevant guide page for runtime behavior.
