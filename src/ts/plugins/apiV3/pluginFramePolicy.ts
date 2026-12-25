import { FONT_HOSTS } from "../../../../shared/cssImportPolicy.ts";

/** How many allowed servers a frame's policy names at most, the latest ones. */
export const MAX_FILE_SERVERS = 100;

/** Whether a policy can name this server. It has no way to write an IPv6 address. */
export const canNameFileServer = (host: string) => /^[a-z\d-]+(\.[a-z\d-]+)*$/.test(host);

/** `http:` in a policy covers `https:` as well. */
const anyPort = (host: string) => `http://${host}:*`;

/**
 * The frame's second policy, for code. The first one runs only scripts with its nonce, but a browser lends the nonce to
 * every `import()` of the plugin's script and quotes it in the text of an `EvalError`. This one knows no nonce, so an
 * address that carries what the plugin has read goes only to an allowed server.
 */
export const codeServerPolicy = (servers: readonly string[]) =>
    ["script-src 'unsafe-inline' 'wasm-unsafe-eval' blob: data:", ...servers.map(anyPort)].join(" ");

/**
 * The rules for the files a plugin's window loads by itself (pictures, sounds, fonts, styles): the app's own, and those
 * of the servers allowed for its script. An address can carry what the plugin has read. The browser reads the rules
 * once, when the frame is made, so a server allowed later needs a new frame.
 */
export function fileServerPolicy(servers: readonly string[]): string {
    const own = ["/api/asset/", "/sw/img/"].map((path) => `${globalThis.location?.origin}${path}`);
    const allowed = servers.map(anyPort);
    const fonts = [...FONT_HOSTS].map((host) => `https://${host}`);
    const files = ["data:", "blob:", ...own, ...allowed].join(" ");
    return [
        `img-src ${files}`,
        `media-src ${files}`,
        `font-src ${[files, ...fonts].join(" ")}`,
        `style-src ${["'unsafe-inline'", ...allowed, ...fonts].join(" ")}`,
    ].join("; ");
}
