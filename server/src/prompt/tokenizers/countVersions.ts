import type { TokenizerFamily } from "../../../../shared/tokenizerChoice.ts";

// Kept apart from `index.ts` so the main thread, which counts through the workers, imports no loader module.

/**
 * The count version of each family, part of the persistent count cache's key (`server/src/prompt/tokens.ts`
 * `tokenCountKey`). Bump a family's number whenever its counts can change: a new payload or package version, a
 * change to its encoder, or to `tiktoken.ts`'s long-piece split. `server/src/tests/tokenCountVersions.test.ts` pins
 * counts per family to remind you. The tiktoken families also key by Node's Unicode version, which their split follows.
 */
export const TOKENIZER_COUNT_VERSIONS = {
    cl100k_base: 1,
    o200k_base: 1,
    novellist: 1,
    claude: 1,
    novelai: 1,
    llama: 1,
    mistral: 1,
    llama3: 1,
    gemma: 2,
    gemmaSentencePiece: 1,
    cohere: 1,
    DeepSeek: 1,
    DeepSeekV4: 1,
    GLM4: 1,
    GLM5: 1,
} satisfies Record<TokenizerFamily, number>;

/** What a family's counts depend on besides the text: its count version, and Node's Unicode tables for tiktoken. */
export function tokenizerCountIdentity(family: TokenizerFamily): string {
    const unicode = family === "cl100k_base" || family === "o200k_base" ? (process.versions.unicode ?? "") : "";
    return `${family}:${TOKENIZER_COUNT_VERSIONS[family]}:${unicode}`;
}
