import { afterEach, describe, expect, it, vi } from "vitest";
import { importCharxOverServer } from "../charxImportClient";
import { authFetch } from "../serverAuth";
import { ServerImportAnswerError } from "../serverImportClient";
import { importProgressStream, line } from "./importProgressStream";

vi.mock("../serverAuth", async () => (await import("./serverAuthMock")).createServerAuthMock());

const result = {
    card: '{"name":"캐릭터 🎵"}',
    moduleData: "AP+A",
    assets: { "assets/표정.webp": "assets/fixture.png" },
    excluded: ["too-big.webp"],
};

afterEach(() => {
    vi.resetAllMocks();
});

describe("importCharxOverServer", () => {
    it.each([0, 2])(
        "uploads the original Blob once and streams %i progress lines before the UTF-8 result",
        async (count) => {
            const { response, onProgress, finish } = importProgressStream(count);
            vi.mocked(authFetch).mockResolvedValue(response);
            const file = new Blob(["opaque CharX bytes"]);
            const encoder = new TextEncoder();
            const answer = count ? result : { card: null, moduleData: null, assets: {}, excluded: [] };
            const bytes = encoder.encode(line(answer));
            const split = count ? bytes.indexOf(encoder.encode("캐")[0]) + 1 : 5;

            const importing = importCharxOverServer(file, { onProgress });
            expect(await finish(importing, bytes, split)).toEqual(answer);
            expect(onProgress).toHaveBeenCalledTimes(count);
            expect(authFetch).toHaveBeenCalledExactlyOnceWith("/api/import/charx", {
                method: "POST",
                headers: { "content-type": "application/octet-stream" },
                body: file,
            });
            expect(vi.mocked(authFetch).mock.calls[0][1].body).toBe(file);
        },
    );

    it.each([
        ["non-JSON", "bad\n"],
        ["non-object", "[]\n"],
        ["unknown line", line({ other: true })],
        ["missing result", line({ done: 1, total: 1 })],
        ["unfinished result", JSON.stringify(result)],
        ["line after result", line(result) + line({ done: 1, total: 1 })],
        ["missing assets discriminator", line({ card: null, moduleData: null, excluded: [] })],
        // The result line's shape: each field checked once (the shared reader's other failures are
        // covered by `moduleImportClient.test.ts`).
        ...[
            ["card", 3],
            ["moduleData", {}],
            ["assets", { image: 1 }],
            ["excluded", [1]],
        ].map(([field, value]) => [
            `invalid ${field}: ${JSON.stringify(value)}`,
            line({ ...result, [field as string]: value }),
        ]),
    ])("rejects a malformed answer: %s", async (_name, body) => {
        vi.mocked(authFetch).mockResolvedValue(new Response(body));
        await expect(importCharxOverServer(new Blob())).rejects.toBeInstanceOf(ServerImportAnswerError);
        expect(authFetch).toHaveBeenCalledTimes(1);
    });
});
