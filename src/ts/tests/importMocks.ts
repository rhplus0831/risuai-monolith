import { vi } from "vitest";
import { createParserMock } from "./moduleParserMocks";

type Parser = typeof import("../parser/parser.svelte");

/** Record Markdown calls without rendering. */
export function createImportParserMock() {
    return {
        ...createParserMock(),
        parseMarkdownSafe: vi.fn<Parser["parseMarkdownSafe"]>(),
    } satisfies Pick<Parser, "risuChatParser" | "parseMarkdownSafe">;
}

/** Spy on the real API instance loaded after this test's module reset. */
export function captureCardAssets(api: Pick<typeof import("../globalApi.svelte"), "saveAsset">, saved: Uint8Array[]) {
    vi.spyOn(api, "saveAsset").mockImplementation(async (bytes) => {
        saved.push(bytes);
        return `asset-${saved.length}`;
    });
}
