// @vitest-environment node
import { createHash } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { TOKENIZER_COUNT_VERSIONS } from "../prompt/tokenizers/countVersions.ts";
import { createTokenizers, TOKENIZER_FAMILIES } from "../prompt/tokenizers/index.ts";
import { fixture, REPO_ROOT } from "./tokenFixtures.ts";

// The persistent token count cache keys each count by its family's count version
// (`server/src/prompt/tokenizers/countVersions.ts`), so stored counts must not outlive a change to a family's
// counts. These pins fail when one changes: the frozen browser ids of a family (`fixtures/tokens/browser-ids.json`,
// which the parity tests hold the families to), and tiktoken counts of single pieces long enough to take
// `tiktoken.ts`'s split. When one fails, bump that family's number in `TOKENIZER_COUNT_VERSIONS`, then update the pin
// here to the new version and value.

const BUMP = "the family's counts changed: bump its TOKENIZER_COUNT_VERSIONS number, then update this pin";

/** Each family's count version and the first 16 hex digits of the SHA-256 of its fixture record. */
const PINS: Record<string, [version: number, fixture: string]> = {
    cl100k_base: [1, "d2c2929c6a0f95f6"],
    o200k_base: [1, "fa0250697c900cc3"],
    novellist: [1, "d042d1253f60525a"],
    claude: [1, "3e50cad0262d8ebd"],
    novelai: [1, "2b14a3eea2fe852f"],
    llama: [1, "7c4896d039956b1e"],
    mistral: [1, "661d48e8308153ab"],
    llama3: [1, "d004f372a05a9ff4"],
    gemma: [2, "02a88a4bbd8ac4c9"],
    gemmaSentencePiece: [1, "2a04df13fb94505a"],
    cohere: [1, "1121029679c00df4"],
    DeepSeek: [1, "d6013dbf57e0b120"],
    DeepSeekV4: [1, "d6013dbf57e0b120"],
    GLM4: [1, "cc490e50a213fbce"],
    GLM5: [1, "151357ec548f43ff"],
};

/** Single pre-tokenizer pieces over 512 UTF-8 bytes, which `tiktoken.ts` splits before encoding. */
const SPLIT_TEXTS = ["a".repeat(5000), "가나다라".repeat(500), "Ab".repeat(1500)];
const SPLIT_PINS = {
    cl100k_base: [1, [625, 2000, 1500]],
    o200k_base: [1, [625, 1506, 1500]],
} as const;

const tokenizers = createTokenizers({ rootDir: REPO_ROOT });
afterAll(() => tokenizers.dispose());

describe("token count versions", () => {
    it("pin every family's fixture ids at its count version", () => {
        expect(Object.keys(TOKENIZER_COUNT_VERSIONS).sort()).toEqual([...TOKENIZER_FAMILIES].sort());
        expect(Object.keys(PINS).sort()).toEqual([...TOKENIZER_FAMILIES].sort());
        for (const family of TOKENIZER_FAMILIES) {
            const digest = createHash("sha256")
                .update(JSON.stringify(fixture.families[family]))
                .digest("hex")
                .slice(0, 16);
            expect([TOKENIZER_COUNT_VERSIONS[family], digest], `${family}: ${BUMP}`).toEqual(PINS[family]);
        }
    });

    it.each(["cl100k_base", "o200k_base"] as const)(
        "pin %s counts of long split pieces at its count version",
        async (family) => {
            const counts: number[] = [];
            for (const text of SPLIT_TEXTS) {
                counts.push(await tokenizers.count(family, text));
            }
            expect([TOKENIZER_COUNT_VERSIONS[family], counts], `${family}: ${BUMP}`).toEqual(SPLIT_PINS[family]);
        },
    );
});
