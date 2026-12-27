import type { GemmaTokenizer } from "@huggingface/transformers";
import { readTokenizerPayload } from "./payloads.ts";

/**
 * Loads the Gemma 4 tokenizer vocabulary (`server/assets/token/gemma/tokenizer.json`, see
 * `server/assets/token/gemma/SOURCE.md`) with Transformers.js's `GemmaTokenizer`.
 */
export async function loadGemmaTokenizer(rootDir: string): Promise<GemmaTokenizer> {
    const [{ GemmaTokenizer }, payload] = await Promise.all([
        import("@huggingface/transformers"),
        readTokenizerPayload(rootDir, "gemma/tokenizer.json"),
    ]);
    return new GemmaTokenizer(JSON.parse(new TextDecoder().decode(payload)), {});
}
