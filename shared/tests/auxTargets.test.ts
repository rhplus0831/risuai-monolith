// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
    customEmbeddingRoute,
    resolveCustomEmbeddingsTarget,
    resolveDeepLXTarget,
    resolveNovelAIImageTarget,
    resolveOpenAICompatImageTarget,
} from "../auxTargets.ts";

// Endpoint construction shared by the tab and server: image endpoints are complete strings;
// embeddings and DeepLX retain their distinct suffix and trailing-slash rules.
describe("stored auxiliary endpoint resolvers", () => {
    it.each([
        ["NovelAI image", resolveNovelAIImageTarget],
        ["OpenAI-compatible image", resolveOpenAICompatImageTarget],
    ] as const)("keeps %s full endpoints, base URLs, and trailing slashes as stored", (_name, resolve) => {
        for (const [stored, expected] of [
            ["https://images.example/v1/generate?sig=a%20b~%2f", "https://images.example/v1/generate?sig=a%20b~%2f"],
            ["https://images.example", "https://images.example"],
            ["https://images.example/v1/", "https://images.example/v1/"],
            ["  https://images.example/render  ", "  https://images.example/render  "],
        ]) {
            expect(resolve(stored), stored).toBe(expected);
        }
    });

    it("trims custom embeddings URLs, keeps the full endpoint, and removes only one slash when appending", () => {
        for (const [stored, expected] of [
            ["  https://embed.example/v1/embeddings  ", "https://embed.example/v1/embeddings"],
            ["https://embed.example/v1", "https://embed.example/v1/embeddings"],
            ["  https://embed.example/v1/  ", "https://embed.example/v1/embeddings"],
            ["https://embed.example/v1/embeddings/", "https://embed.example/v1/embeddings/embeddings"],
            ["https://embed.example/v1//", "https://embed.example/v1//embeddings"],
            ["https://embed.example/v1/?model=a%2Fb#route", "https://embed.example/v1/embeddings?model=a%2Fb#route"],
            ["https://embed.example/v1/embeddings?model=b", "https://embed.example/v1/embeddings?model=b"],
            ["https://embed.example/v1#section", "https://embed.example/v1/embeddings#section"],
        ]) {
            expect(resolveCustomEmbeddingsTarget(stored), stored).toBe(expected);
        }
    });

    it("keeps a query name that only logs mask in the vector cache route, so stored vectors stay valid", () => {
        const url = new URL("https://embed.example/v1/embeddings?keyspace=a&token=b");
        expect(JSON.parse(customEmbeddingRoute(url))).toEqual([
            "https:",
            "embed.example",
            "/v1/embeddings",
            [["keyspace", "a"]],
        ]);
    });

    it("removes one DeepLX trailing slash before keeping or appending translate", () => {
        for (const [stored, expected] of [
            ["http://localhost:1188/translate", "http://localhost:1188/translate"],
            ["http://localhost:1188", "http://localhost:1188/translate"],
            ["http://localhost:1188/", "http://localhost:1188/translate"],
            ["http://localhost:1188/translate/", "http://localhost:1188/translate"],
            ["http://localhost:1188//", "http://localhost:1188//translate"],
        ]) {
            expect(resolveDeepLXTarget(stored), stored).toBe(expected);
        }
    });
});
