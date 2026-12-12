import { deflateSync, gzipSync, zlibSync } from "fflate";
import { describe, expect, it } from "vitest";
import { inflatePreset } from "../presetImport";

describe("compressed preset import budget", () => {
    it.each([
        ["gzip", gzipSync],
        ["zlib", zlibSync],
        ["deflate", deflateSync],
    ] as const)("admits exactly the byte limit and rejects one byte over for %s", (_, compress) => {
        const data = new TextEncoder().encode("Local prompt preset.".repeat(12));
        const packed = compress(data);
        expect(inflatePreset(packed, data.length)).toEqual(data);
        expect(inflatePreset(packed, data.length - 1)).toBeNull();
    });

    it("counts output across multiple pushes", () => {
        const lines = Array.from({ length: 1300 }, (_, i) => `prompt ${i}`);
        const data = new TextEncoder().encode(lines.join("\n"));
        const packed = gzipSync(data);
        expect(packed.length).toBeGreaterThan(2048);
        expect(inflatePreset(packed, data.length)).toEqual(data);
        expect(inflatePreset(packed, data.length - 1)).toBeNull();
    });
});
