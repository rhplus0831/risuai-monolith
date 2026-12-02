import { describe, expect, it } from "vitest";
import { StreamingPrePass, StreamingRenderCache, stableStreamingPrefix } from "./streamingRender";

describe("incremental streaming render cache", () => {
    it("caches completed prose paragraphs (including inline markdown) and closed fences so updates parse O(delta)", async () => {
        const cache = new StreamingRenderCache();
        const parsedChunks: string[] = [];
        const parse = async (part: string) => {
            parsedChunks.push(part);
            return `<chunk>${part}</chunk>`;
        };
        const ctx = { policy: 1 };

        const p1 = "She *smiles* and writes `hello`.\n\n";
        const p2a = "```ts\nconst x = 1;";
        const p2 = "```ts\nconst x = 1;\n```\n\n";
        const p3 = "Second **bold** paragraph continuing";

        const out1 = await cache.render(p1 + p2a, ctx, parse);
        expect(out1).toBe(`<chunk>${p1}</chunk><chunk>${p2a}</chunk>`);
        expect(parsedChunks).toEqual([p1, p2a]);

        parsedChunks.length = 0;
        const out2 = await cache.render(p1 + p2 + p3, ctx, parse);
        expect(out2).toBe(`<chunk>${p1}</chunk><chunk>${p2}</chunk><chunk>${p3}</chunk>`);
        // p1 was NEVER reparsed; only newly completed p2 and active tail p3 were parsed.
        expect(parsedChunks).toEqual([p2, p3]);

        // Context change invalidates cache and reparses from scratch.
        parsedChunks.length = 0;
        const out3 = await cache.render(p1 + p2 + p3, { policy: 2 }, parse);
        expect(out3).toBe(`<chunk>${p1 + p2}</chunk><chunk>${p3}</chunk>`);
        expect(parsedChunks).toEqual([p1 + p2, p3]);
    });

    it("falls back to canonical full render on CBS, HTML, lists, or rewrites", async () => {
        expect(stableStreamingPrefix("Hello {{user}}\n\nNext")).toBeNull();
        expect(stableStreamingPrefix("<div>hi</div>\n\nNext")).toBeNull();
        expect(stableStreamingPrefix("- item 1\n\nNext")).toBeNull();

        const cache = new StreamingRenderCache();
        const parsed: string[] = [];
        const parse = async (part: string) => {
            parsed.push(part);
            return `[${part}]`;
        };
        await cache.render("One.\n\nTwo", "c1", parse);
        parsed.length = 0;
        // Rewrite of earlier prefix resets cache.
        await cache.render("Changed.\n\nTwo", "c1", parse);
        expect(parsed).toEqual(["Changed.\n\n", "Two"]);
        // Unsafe syntax returns null so caller runs canonical full path.
        expect(await cache.render("Changed.\n\n{{user}}", "c1", parse)).toBeNull();
    });

    it("StreamingPrePass caches completed prefix and resets when context changes", () => {
        const pre = new StreamingPrePass();
        const seen: string[] = [];
        const run = (part: string) => {
            seen.push(part);
            return part.toUpperCase();
        };

        expect(pre.render("alpha *one*\n\nbeta", run, true, "ctx-1")).toBe("ALPHA *ONE*\n\nBETA");
        expect(seen).toEqual(["alpha *one*\n\n", "beta"]);

        seen.length = 0;
        expect(pre.render("alpha *one*\n\nbeta gamma", run, true, "ctx-1")).toBe("ALPHA *ONE*\n\nBETA GAMMA");
        // Prefix is not re-evaluated on append.
        expect(seen).toEqual(["", "beta gamma"]);

        // Context shift (e.g. row index shifted after prepending older page) invalidates cache.
        seen.length = 0;
        expect(pre.render("alpha *one*\n\nbeta gamma", run, true, "ctx-2")).toBe("ALPHA *ONE*\n\nBETA GAMMA");
        expect(seen).toEqual(["alpha *one*\n\n", "beta gamma"]);
    });
});
