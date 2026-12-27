# Risuai Monolith

<picture>
  <img alt="Risuai" src="public/logo_typo_small.avif" width="400"/>
</picture>

[![Svelte](https://img.shields.io/badge/svelte-5-red?logo=svelte)](https://svelte.dev/) [![Typescript](https://img.shields.io/badge/typescript-5.9-blue?logo=typescript)](https://www.typescriptlang.org/) [![Vite](https://img.shields.io/badge/vite-8-%23646CFF?logo=vite)](https://vite.dev/) [![Tailwind CSS](https://img.shields.io/badge/tailwindcss-4-%2306B6D4?logo=tailwindcss)](https://tailwindcss.com/)

Risuai Monolith (formerly Risuai Metatron) is a fork of [Risuai](https://github.com/kwaroran/Risuai), an AI roleplay chat client. It rebuilds Risuai around the self-host server: the browser is a client of a Hono/Node server that stores all data and generates the replies. The built client requires that server; there is no standalone static, desktop, or mobile build.

## How it differs from Risuai

- **Server only**: The static web build, the Tauri desktop app, and the Capacitor mobile app are gone. Every device uses the server through a browser, and the app can be installed as a PWA.
- **Replies are generated on the server**: Prompt assembly, the lorebook, regex scripts, triggers, Lua, memory, and the provider request run in a server job. The reply streams into the tab, and the job keeps running (for up to 30 minutes) when the tab closes or the connection drops. Any device can stop it. Only a step that needs a tab, such as a plugin's model provider, waits for one.
- **Remote Host and job handoff**: A tab in Remote Host Mode on another device (or the [headless host](#headless-host)) can run a send from its start, so the sending device can close. When the device that started a job stops answering, a tab on another device takes over the job's remaining plugin steps.
- **Data lives on the server**: Characters, chats, and settings are records in SQLite databases under `save/`, and assets are files in `save/assets/`. Several tabs and devices can use one server at the same time. A change reaches the other open tabs over a WebSocket feed, and a tab whose write loses to a newer one reloads that record and says so.
- **Snapshots, backups, and checkpoints**: The server snapshots its database every ten minutes when something changed and keeps the newest 20; restore one from Settings → Storage. Settings → Backups saves and loads a full backup file. A chat can save checkpoints, by hand or automatically, and load one later.
- **Unsent work is recovered**: The browser journals composer text and edits the server has not confirmed yet, and offers them back after a crash, a reload, or an outage.
- **API keys stay on the server**: A key is write-only: the browser sends it once and afterwards sees only whether it is set. Keys are named and shared between Connections (a model with its key, URL, and options), and a Model Preset picks the Connection for the main and auxiliary models, and optionally separate ones for memory, translation, emotion, and other auxiliary requests. The full backup leaves keys out.
- **Structured memory**: A long-term memory that keeps a chat's events, pages, and open threads as records. The server updates them after each reply and adds the relevant ones to the prompt. Threads that have gone quiet for a set number of replies show beside the composer, where you can close them, put them on hold (which leaves them out of the prompt), or ask the memory model to review them.
- **Request history**: The server records its LLM requests with credentials redacted, and how long each stage of a reply's job took, so a failed or slow reply can be traced to the request or stage behind it. A setting stops it from storing request content.
- **Notifications**: Web Push tells you when a reply finished while the app was in the background.
- **Plugins**: Only API 3.0 plugins run. Plugins written for older API versions stay listed as unsupported. A plugin can be set to run a chat instance for each chat a tab generates, so a plugin written for one visible chat works for jobs in other chats too.
- **Chat tools**: Search message text across all chats, one character's chats, or the current chat, and search the settings. Keep memos beside a chat, written by hand or from a message's selected text; memos stay out of the prompt. Deleted chats go to a trash and are deleted for good after 30 days by default. A screenshot can capture only the messages you select.
- **No Risu Account**: Account login and cloud sync are removed. RisuRealm remains for browsing and downloading characters.
- **Metatron theme**: A new interface theme, next to the ones Risuai has.

## Features

- **Model providers**: OpenAI, Anthropic, Google (Gemini and Vertex AI), AWS Bedrock, MistralAI, Cohere, DeepSeek, DeepInfra, NovelAI, OpenRouter, NanoGPT, Ollama, Ooba, Kobold, Horde, and any OpenAI-compatible endpoint.
- **Emotion images**: Shows the character's image for the expression of the current reply.
- **Group chats**: Several characters in one chat.
- **Lorebook**: Keyword-activated context, also known as world info or a memory book.
- **Prompting**: Prompt presets with a freely ordered prompt, conditions, and variables.
- **Regex scripts, triggers, and Lua**: Change the model's output or build a custom GUI.
- **Plugins**: Add model providers, hooks, UI, MCP tools, and storage from a sandboxed iframe. See the [plugin guide](docs/plugin-api/README.md).
- **MCP**: Connect remote MCP servers (streamable HTTP or SSE, with OAuth) or use the built-in tools.
- **Translation**: Google, DeepL, DeepLX, or an LLM translate input and output. A message keeps its translation, and the chat can show both texts.
- **Long-term memory**: SupaMemory, HypaMemory V2 and V3, HanuraiMemory, and Structured memory.
- **TTS**: ElevenLabs, Web Speech, VOICEVOX, OpenAI, NovelAI, Huggingface, VITS, GPT-SoVITS, and fish-speech.
- **Image generation**: Stable Diffusion WebUI, NovelAI, Dall-E, Stability API, Fal.ai, ComfyUI, Imagen, WaveSpeedAI, and OpenAI-compatible endpoints.
- **Additional assets**: Embed images, audio, and video in a character and show them in the chat or as its background.
- **Themes**: Metatron, Standard Risu, Waifulike, Mobile Chat, CardBoard, and Custom HTML.
- **Languages**: English, Deutsch, Español, 한국어, 中文 (simplified and traditional), and Tiếng Việt.

## Installation

Risuai Monolith runs only through its self-host server: the built client stores its data on the server and shows a notice when it is opened any other way (for example from static hosting).

### Prerequisites

- Node.js 24+
- pnpm 10 (the version pinned in `package.json` `packageManager`)

### Running from source

```
pnpm install
pnpm build
pnpm run server
```

Then open `http://localhost:6001/`. The server listens on `PORT` (default 6001) and switches to HTTPS when `server/ssl/certificate/server.key` and `server.crt` exist.

The first browser to open the server sets its password. To choose the password before the first start, set `RISU_PASSWORD_SHA256` to its SHA-256 hex digest (`printf '%s' '<password>' | sha256sum`). The server keeps its data in `save/` unless `RISU_SAVE_DIR` names another directory.

The server listens on every network interface, so other devices on your network can open it (and set its password if you have not). If only this computer should reach it, start it with:

```
pnpm run server:local-only
```

It then listens on `127.0.0.1` only (`./server.sh --local-only` and `server.bat --local-only` do the same). To pick another address, set `RISU_HOST`.

The server console prints startup, shutdown, and failures. Set `RISU_LOG_LEVEL=debug` to also print each page load's address, failed logins, and trigger console output, or `warn`/`error` for less. In the app, Settings → Advanced → Developer & diagnostics → Print debug output does the same for this browser's console.

To use the server from another device, serve it over HTTPS, either with the certificate files above or behind a reverse proxy (set `TRUST_PROXY` for the proxy). Signing in and notifications use browser features that work only on HTTPS or `localhost`.

The AI disclosure (the warning on an empty chat, the request-info disclaimer, and the model button on every reply) is off by default. Set `RISU_AI_DISCLOSURE=1` for the server (for example `RISU_AI_DISCLOSURE=1 pnpm run server`) to show it; changing it needs a server restart and a page reload. The dev server below reads the same variable from its shell.

### Headless host

From a development checkout with dependencies installed, a built client, and system Chrome, start the server and then, in another terminal, the host:

```sh
pnpm run server
pnpm host:headless
```

Set the server's password from a person's browser first. On the host's first start, provide `RISU_HEADLESS_HOST_PASSWORD` in its environment; later starts reuse the login in `host-profile/`. That folder is a login: keep it private. Stop with Ctrl-C or SIGTERM so Chrome writes the profile. It also runs on Windows (set variables in PowerShell with `$env:RISU_HEADLESS_HOST_PASSWORD = "..."` before `pnpm host:headless`) and macOS, where it finds an installed Google Chrome by itself.

Give the plugins their standing grants first from Settings → Plugin on another device. The host logs ordinary app dialogs and dismisses them with Escape, which denies permission prompts. After a restore, it logs the terminal notice and clicks OK so the app can reload. It appears as **Headless host** for other devices to send through. It connects only over loopback; settings, including a different Chrome binary, name, profile, port or how much of the page's console it logs, are in the [headless host guide](docs/structure/build-test-platforms.md#headless-host).

### Development

Run the self-host server and the Vite dev server side by side:

```
pnpm run server
pnpm dev
```

Open `http://localhost:5174/`. The dev server injects the server flag and forwards `/api`, `/proxy`, `/proxy2`, and `/hub-proxy` to `http://localhost:6001`. Set `RISU_DEV_SERVER` (for example `RISU_DEV_SERVER=https://localhost:6001 pnpm dev`) when the server uses HTTPS or another port. The dev origin keeps its own login key, so you sign in once there as well.

`pnpm dev:human` starts both at once on `127.0.0.1` (server 6001, Vite 5174) and restarts the server when its source changes. `pnpm dev:agent` is the same for coding agents: ports 6419/6418 on loopback, no login, and a throwaway copy of `save/` in `save-agent/`.

### Docker Installation

You can also run Risuai Monolith using Docker. This method is particularly useful for web hosting.

1. Build the image from the repository root:

   ```
   docker build -t risuai \
     --build-arg RISU_BUILD_COMMIT=$(git rev-parse HEAD) \
     --build-arg RISU_BUILD_DATE=$(git log -1 --format=%cs) \
     --build-arg RISU_BUILD_DIRTY=$(test -z "$(git status --porcelain)" || echo true) .
   ```

   The build arguments give the version shown in the app (the image has no `.git`); without them it shows `unknown`.

2. Run the container, keeping saved data in the `risuai-save` volume:

   ```
   docker run -d --name risuai --restart always -p 6001:6001 -v risuai-save:/app/save risuai
   ```

   Add `-e RISU_AI_DISCLOSURE=1` to show the AI disclosure (see [Running from source](#running-from-source)).

3. Access Risuai Monolith at `http://localhost:6001` in your web browser.

The server makes every provider request itself, so inside the container `localhost` is the container, not your machine. To reach a provider running on the host (for example Ollama or a local OpenAI-compatible server), use `http://host.docker.internal:<port>` and add `--add-host host.docker.internal:host-gateway` to `docker run` on Linux, or use the host's LAN address.

#### Caddy Compose builds

For build IDs and update notices, run these commands from the repository root on every upgrade.

```sh
docker compose -f deploy/docker-compose.caddy.yml build \
  --build-arg RISU_BUILD_COMMIT="$(git rev-parse HEAD)" \
  --build-arg RISU_BUILD_DATE="$(git log -1 --format=%cs)" \
  --build-arg RISU_BUILD_DIRTY="$(test -z "$(git status --porcelain)" || echo true)" metatron &&
docker compose -f deploy/docker-compose.caddy.yml up -d --no-build
```

The Caddy Compose file ignores `RISU_BUILD_*` values saved in `.env` because a stale commit can cause the server to skip record normalization after an upgrade. A plain `up --build` still works with an unknown build ID. The server then normalizes on every start and clients cannot detect upgrades by build ID. The Compose service name (`metatron`) and `METATRON_DOMAIN` keep the project's previous name for compatibility.

### Updating

1. Let running replies finish, and save or copy the text in open editors.
2. Stop the server and copy its data folder: `save/`, the folder in `RISU_SAVE_DIR`, or the Docker volume. An older version may refuse data that a newer one has used, so this copy is your way back.
3. Get the new version, run `pnpm install` and `pnpm build`, and start the server. With Docker, build the image again and start a new container with the same volume.
4. Reload every open page, one after the other. Most of them say that the server was updated and offer the button. Wait about ten seconds between two pages: several starts that end early turn on Safe boot, which leaves out plugins and custom CSS. If that happens, close its notice, wait ten seconds, and reload.

Data from October 2026 or earlier is converted at the first start, and those versions cannot open the folder afterwards. A chat that used memory then asks you to choose its memory mode before the next message.

## Coming from Risuai

- **Import**: Settings → Backups → Load Backup Locally accepts a backup file (`.bin`) saved by Risuai. Risu Account data is not imported, and a backup encrypted with a Risu Account is refused. Plugins older than API 3.0 are imported but do not run.
- **Export**: The RisuAI-compatible backup button in the same place saves a file that Risuai's Load Backup reads. It asks whether to include API keys, and reports what Risuai has no place for, such as stored translations, reroll candidates, inlays, and plugin storage.
- **Files**: Character cards (`.png`, `.charx`, `.json`), modules (`.risum`), and prompt presets (`.risup`) use Risuai's formats.

## Documentation

- [STRUCTURE.md](STRUCTURE.md): The index of the architecture guides, for contributors and coding agents.
- [docs/plugin-api/](docs/plugin-api/README.md): The plugin author guide.
- [docs/backlog/upstream-ledger.md](docs/backlog/upstream-ledger.md): Which Risuai changes this fork has taken.

## Upstream and license

Risuai Monolith (formerly Risuai Metatron) is based on [Risuai](https://github.com/kwaroran/Risuai) by Kwaroran and keeps its license, [GPL-3.0](LICENSE). The version in `version.json` is the Risuai release this fork is compatible with. The home menu shows it with the fork's own version (`metatron` in the same file), as in `v2026.10.295/Monolith-0.1`; clicking that line asks, then copies it with the build ID (commit date and hash).

Existing internal and compatibility identifiers—the `metatron` key in `version.json`, the `Metatron` theme name and stored value (`"metatron"`), the frozen `Metatron diagnostic report v1` header, `metatron-request-share`, the `metatron-settings` export report code, the Caddy Compose service `metatron` / `METATRON_DOMAIN`, and older documents and reports—keep the previous name so existing data, validations, and deployments continue to work.

## Acknowledgements

Risuai Monolith was planned with other Risuai forks and community plugins open beside it. Their features, policies, and bug fixes were studied, and many of Monolith's features started from an idea one of them had first:

- [PocketRisu](https://github.com/PocketRisu/PocketRisu): the storage dashboard and asset cleanup, the deletion and disk space policies, settings search, and a list of bug fixes that was checked against Monolith's code.
- [RisuBard](https://github.com/rpaddict/RisuBard), a fork of PocketRisu: script state per reroll, named chat checkpoints, OOC turns, and turn markers in memory.
- [HaejeokRisuai](https://github.com/nevaeh5379/HaejeokRisuai): message search across chats, Korean-aware fuzzy matching, server-made thumbnails, and stopping a generation from another device.
- [RisuNest](https://github.com/rsyumi/RisuNest): the alert queue, plugin safe mode, asset cleanup with a storage dashboard, and the network guard for unit tests.
- [Archive Center](https://github.com/Flazer31/archive-center), [Dusk Atelier](https://github.com/Pyser08/Dusk-Atelier) (v1.8.0, a revision prior to Nov 30, 2026; analyzed on Nov 1, 2026 before the Nov 30, 2026 license change), and HypaPlus-R: community memory systems, studied for the structured memory.

The [fork feature ledger](docs/backlog/fork-feature-ledger.md) records what became of each idea, and the app lists these projects under Settings › Advanced & about › Source & credits. Thank you to the authors of these projects.
