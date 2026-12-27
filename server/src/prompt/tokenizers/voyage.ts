import { loadWebTokenizer, type WebTokenizer } from "./webTokenizers.ts";

/**
 * Loads the vendored Voyage embedding tokenizer (`server/assets/token/voyage/tokenizer.json`, see
 * `server/assets/token/voyage/SOURCE.md`) through the shared web-tokenizer queue so concurrent
 * first loads in one thread do not overwrite `@mlc-ai/web-tokenizers`'s global wasm binding.
 */
export async function loadVoyageTokenizer(rootDir: string): Promise<WebTokenizer> {
    return loadWebTokenizer(rootDir, "json", "voyage/tokenizer.json");
}
