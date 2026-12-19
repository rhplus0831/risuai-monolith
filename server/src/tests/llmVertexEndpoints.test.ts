// @vitest-environment node
import { describe, expect, it } from "vitest";
import { createAdapterRuns, json, prompt } from "./llmProviderAdaptersHarness.ts";

const { run } = createAdapterRuns({ next: 0 });

async function expectEndpoint(aiModel: string, url: string) {
    const { calls, result } = await run({
        settings: {
            preset: { aiModel },
            providers: { vertexRegion: "us-central1" },
            secrets: {
                google: { projectId: "test-project" },
                vertexClientEmail: "svc@example.test",
                vertexPrivateKey: "fake-private-key",
            },
        },
        arg: prompt(),
        upstream: () => json({ candidates: [{ content: { parts: [{ text: "Hello" }] } }] }),
    });
    expect(calls.map((call) => call.url)).toEqual([url]);
    expect(result).toEqual({ type: "success", result: "Hello" });
}

describe("Vertex model endpoints", () => {
    it.each([
        [
            "gemini-4-carbon-vertex",
            "https://aiplatform.googleapis.com/v1/projects/test-project/locations/global/publishers/google/models/gemini-4-carbon:generateContent",
        ],
        [
            "gemini-4-neon-vertex",
            "https://aiplatform.googleapis.com/v1/projects/test-project/locations/global/publishers/google/models/gemini-4-neon:generateContent",
        ],
        [
            "gemini-helium-vertex",
            "https://aiplatform.googleapis.com/v1/projects/test-project/locations/global/publishers/google/models/gemini-helium:generateContent",
        ],
        [
            "gemini-4-hydrogen-vertex",
            "https://aiplatform.googleapis.com/v1/projects/test-project/locations/global/publishers/google/models/gemini-4-hydrogen:generateContent",
        ],
        [
            "gemini-4-argon-vertex",
            "https://aiplatform.googleapis.com/v1/projects/test-project/locations/global/publishers/google/models/gemini-4-argon:generateContent",
        ],
        [
            "gemini-flash-latest-vertex",
            "https://aiplatform.googleapis.com/v1/projects/test-project/locations/global/publishers/google/models/gemini-flash-latest:generateContent",
        ],
    ])("sends %s to global when the configured region is us-central1", expectEndpoint);

    it("sends gemini-2.5-flash-vertex to the configured us-central1 region", async () => {
        await expectEndpoint(
            "gemini-2.5-flash-vertex",
            "https://us-central1-aiplatform.googleapis.com/v1/projects/test-project/locations/us-central1/publishers/google/models/gemini-2.5-flash:generateContent",
        );
    });
});
