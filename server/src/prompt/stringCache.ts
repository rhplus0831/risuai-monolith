/** Byte-bounded LRU for strings keyed by SHA-256 hex digests. */
export function createStringCache({
    maxBytes = 16 * 1024 * 1024,
    maxEntryBytes = 2 * 1024 * 1024,
}: { maxBytes?: number; maxEntryBytes?: number } = {}) {
    const entries = new Map<string, { value: string; bytes: number }>();
    let bytes = 0;
    let hits = 0;
    let misses = 0;
    return {
        get(key: string): string | undefined {
            const entry = entries.get(key);
            if (entry === undefined) {
                misses++;
                return undefined;
            }
            hits++;
            entries.delete(key);
            entries.set(key, entry);
            return entry.value;
        },
        set(key: string, value: string): void {
            const size = Buffer.byteLength(value, "utf8") + 128;
            if (size > maxEntryBytes || size > maxBytes) {
                return;
            }
            const previous = entries.get(key);
            if (previous !== undefined) {
                bytes -= previous.bytes;
                entries.delete(key);
            }
            entries.set(key, { value, bytes: size });
            bytes += size;
            for (const [oldest, entry] of entries) {
                if (bytes <= maxBytes) {
                    break;
                }
                entries.delete(oldest);
                bytes -= entry.bytes;
            }
        },
        clear(): void {
            entries.clear();
            bytes = hits = misses = 0;
        },
        stats: () => ({ entries: entries.size, bytes, hits, misses }),
    };
}
