/**
 * Checkpoints in legacy HypaMemory's newest-first JSON array. A full row carries all chunks so
 * earlier cursors with the same history only store a prefix length and an empty hypa array.
 * An unrelated history (including edited or imported chunks) starts another run of full data.
 */
export type LegacyHypaEntry = { id: string; supa: string; hypa: string[]; hypaPrefix?: number };

/**
 * Keep reachable cursors when branching or replacing a checkpoint. If a full row disappears,
 * materialize its first surviving prefix before dropping the source. With no filter, materialize
 * every prefix for readers of the original wire format.
 */
export function selectLegacyHypa(entries: LegacyHypaEntry[], keep?: (entry: LegacyHypaEntry) => boolean) {
    const result: LegacyHypaEntry[] = [];
    let chunks: string[] | undefined;
    let retained = 0;
    for (const entry of entries) {
        const length = entry?.hypaPrefix;
        if (length === undefined) {
            chunks = entry?.hypa;
            retained = 0;
        }
        if (keep && !keep(entry)) continue;
        if (length === undefined) {
            result.push(entry);
            retained = chunks?.length ?? 0;
            continue;
        }
        if (!Array.isArray(chunks) || !Number.isInteger(length) || length < 1 || length > chunks.length) {
            throw new Error("Invalid legacy HypaMemory prefix");
        }
        if (keep && length <= retained) {
            result.push(entry);
        } else {
            const { hypaPrefix, ...row } = entry;
            result.push({ ...row, hypa: chunks.slice(0, length) });
            retained = length;
        }
    }
    return result;
}

/** Restore independent chunk arrays in compatible exports without reformatting other saved text. */
export function expandLegacyHypa(data: string): string {
    if (typeof data !== "string" || !data.startsWith("hypa:") || !data.includes('"hypaPrefix"')) return data;
    const start = data.indexOf("\n") + 1;
    try {
        const entries = JSON.parse(data.slice(start));
        if (Array.isArray(entries)) return data.slice(0, start) + JSON.stringify(selectLegacyHypa(entries));
    } catch {
        // Preserve unreadable hand-edited data verbatim.
    }
    return data;
}
