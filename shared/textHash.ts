/**
 * A fast non-cryptographic 53-bit hash: cyrb53 with seed 0 over the text's UTF-16 code units,
 * written as 14 lowercase hexadecimal digits by default, or unpadded base 36. Synchronous and
 * without `crypto.subtle`, so it works on plain-HTTP origins too. It is not a security boundary.
 */
export function textHash(text: string, radix: 16 | 36 = 16): string {
    return new TextHash().update(text).digest(radix);
}

/** Incremental form of textHash for inputs such as a transcript read one row at a time. */
export class TextHash {
    private h1 = 0xdeadbeef;
    private h2 = 0x41c6ce57;

    update(text: string) {
        let { h1, h2 } = this;
        for (let i = 0; i < text.length; i++) {
            const code = text.charCodeAt(i);
            h1 = Math.imul(h1 ^ code, 2654435761);
            h2 = Math.imul(h2 ^ code, 1597334677);
        }
        this.h1 = h1;
        this.h2 = h2;
        return this;
    }

    digest(radix: 16 | 36 = 16): string {
        let { h1, h2 } = this;
        h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
        h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
        h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
        h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
        const value = 4294967296 * (2097151 & h2) + (h1 >>> 0);
        return radix === 16 ? value.toString(16).padStart(14, "0") : value.toString(36);
    }
}
