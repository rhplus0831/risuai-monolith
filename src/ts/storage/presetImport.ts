import { Decompress } from "fflate";

// A single prompt preset can include an image. Allow 16 MiB for the MessagePack container and
// another MiB on disk for framing and DEFLATE overhead on the encrypted (incompressible) bytes.
export const MAX_PRESET_BYTES = 16 * 1024 * 1024;
export const MAX_PRESET_FILE_BYTES = MAX_PRESET_BYTES + 1024 * 1024;

/**
 * Gzip, zlib or raw DEFLATE, as for older presets. Streaming avoids allocating the size claimed
 * by a gzip trailer. Limit the compressed bytes in each push because the callback only runs
 * after that push has inflated. Never hand a truncated container to the MessagePack reader.
 */
export function inflatePreset(data: Uint8Array, maxBytes = MAX_PRESET_BYTES): Uint8Array | null {
    const chunks: Uint8Array[] = [];
    let total = 0;
    const stream = new Decompress((chunk) => {
        total += chunk.length;
        if (chunk.length && total <= maxBytes) chunks.push(chunk);
    });
    const step = 2048;
    for (let start = 0; start < data.length; start += step) {
        const end = start + step;
        stream.push(data.subarray(start, end), end >= data.length);
        if (total > maxBytes) return null;
    }
    if (chunks.length === 1) return chunks[0];
    const result = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
        result.set(chunk, offset);
        offset += chunk.length;
    }
    return result;
}
