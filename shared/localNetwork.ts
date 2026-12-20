/**
 * Host classification shared by `src/ts/network/localNetwork.ts` and the server request layer.
 * This recognizes local names and addresses; it does not resolve DNS or authorize a proxy target.
 */

function normalizeHost(hostname: string): string {
    return hostname
        .trim()
        .toLowerCase()
        .replace(/^\[|\]$/g, "")
        .split("%")[0]
        .replace(/\.+$/, "");
}

function isIPv4(host: string): boolean {
    const parts = host.split(".");
    if (parts.length !== 4) {
        return false;
    }
    for (const part of parts) {
        if (!/^\d+$/.test(part)) {
            return false;
        }
        const value = Number(part);
        if (!Number.isInteger(value) || value < 0 || value > 255) {
            return false;
        }
    }
    return true;
}

function isLocalIPv4(host: string): boolean {
    if (!isIPv4(host)) {
        return false;
    }
    const [a, b] = host.split(".").map((v) => Number(v));
    if (a === 10) {
        return true;
    }
    if (a === 172 && b >= 16 && b <= 31) {
        return true;
    }
    if (a === 192 && b === 168) {
        return true;
    }
    if (a === 169 && b === 254) {
        return true;
    }
    return false;
}

function isLocalIPv6(host: string): boolean {
    if (!host.includes(":")) {
        return false;
    }

    if (host === "::1") {
        return true;
    }

    const first = host.split(":")[0];
    if (!first) {
        return false;
    }

    const firstHextet = Number.parseInt(first, 16);
    if (!Number.isFinite(firstHextet)) {
        return false;
    }

    // fc00::/7
    if (firstHextet >= 0xfc00 && firstHextet <= 0xfdff) {
        return true;
    }

    // fe80::/10
    if (firstHextet >= 0xfe80 && firstHextet <= 0xfebf) {
        return true;
    }

    return false;
}

/**
 * Recognizes private/link-local IPv4, unique-local/link-local IPv6, `.local` and bare single-label
 * hosts, plus `localhost`, `127.0.0.1`, `0.0.0.0`, and `::1`. Other IPv4 loopback addresses are not
 * included. Host case, surrounding whitespace, IPv6 brackets, zone suffixes and trailing DNS root dots
 * are normalized.
 */
export function isLocalNetworkHost(hostname: string): boolean {
    const host = normalizeHost(hostname);
    if (!host) {
        return false;
    }

    if (host === "localhost" || host === "127.0.0.1" || host === "0.0.0.0" || host === "::1") {
        return true;
    }

    if (host.endsWith(".local")) {
        return true;
    }

    // Docker/lan internal DNS labels like "litellm" or "model-server"
    if (/^[a-z0-9_-]+$/i.test(host) && !host.includes(".")) {
        return true;
    }

    if (isLocalIPv4(host)) {
        return true;
    }

    if (isLocalIPv6(host)) {
        return true;
    }

    return false;
}

/** Classifies an absolute URL's hostname; a malformed or relative URL is not a local-network URL. */
export function isLocalNetworkUrl(url: string): boolean {
    try {
        const parsed = new URL(url);
        return isLocalNetworkHost(parsed.hostname);
    } catch {
        return false;
    }
}

function parseIPv4Octets(host: string): [number, number, number, number] | null {
    if (!isIPv4(host)) {
        return null;
    }
    const octets = host.split(".").map((v) => Number(v));
    return [octets[0], octets[1], octets[2], octets[3]];
}

function isRestrictedIPv4Octets([a, b, c]: readonly [number, number, number, number]): boolean {
    return (
        a === 0 ||
        a === 10 ||
        (a === 100 && b >= 64 && b <= 127) ||
        a === 127 ||
        (a === 169 && b === 254) ||
        (a === 172 && b >= 16 && b <= 31) ||
        (a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99))) ||
        (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
        (a === 203 && b === 0 && c === 113) ||
        a >= 224
    );
}

function parseIPv6Hextets(host: string): number[] | null {
    const doubleColonParts = host.split("::");
    if (doubleColonParts.length > 2) {
        return null;
    }

    const parseSide = (side: string, allowEmbeddedIPv4: boolean): number[] | null => {
        if (!side) {
            return [];
        }
        const rawGroups = side.split(":");
        const out: number[] = [];
        for (let i = 0; i < rawGroups.length; i++) {
            const group = rawGroups[i];
            if (!group) {
                return null;
            }
            if (group.includes(".")) {
                if (!allowEmbeddedIPv4 || i !== rawGroups.length - 1) {
                    return null;
                }
                const octets = parseIPv4Octets(group);
                if (!octets) {
                    return null;
                }
                out.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]);
                continue;
            }
            if (!/^[0-9a-f]{1,4}$/i.test(group)) {
                return null;
            }
            out.push(Number.parseInt(group, 16));
        }
        return out;
    };

    if (doubleColonParts.length === 1) {
        const groups = parseSide(doubleColonParts[0], true);
        return groups && groups.length === 8 ? groups : null;
    }

    const left = parseSide(doubleColonParts[0], false);
    const right = parseSide(doubleColonParts[1], true);
    if (!left || !right) {
        return null;
    }
    const missing = 8 - (left.length + right.length);
    if (missing < 1) {
        return null;
    }
    return [...left, ...Array<number>(missing).fill(0), ...right];
}

function isRestrictedIPv6(host: string): boolean {
    const hextets = parseIPv6Hextets(host);
    if (!hextets) {
        // Malformed IPv6 fails closed.
        return true;
    }

    // ::/96 includes IPv4-compatible addresses, unspecified, and loopback.
    if (hextets.slice(0, 6).every((value) => value === 0)) {
        return true;
    }

    const embeddedOctets = (high: number, low: number): [number, number, number, number] => [
        high >> 8,
        high & 0xff,
        low >> 8,
        low & 0xff,
    ];

    // IPv4-mapped (::ffff:0:0/96)
    if (
        hextets[0] === 0 &&
        hextets[1] === 0 &&
        hextets[2] === 0 &&
        hextets[3] === 0 &&
        hextets[4] === 0 &&
        hextets[5] === 0xffff
    ) {
        return isRestrictedIPv4Octets(embeddedOctets(hextets[6], hextets[7]));
    }

    // IPv4-translated (::ffff:0:0:0/96) and NAT64 well-known prefix (64:ff9b::/96)
    if (
        (hextets[0] === 0 &&
            hextets[1] === 0 &&
            hextets[2] === 0 &&
            hextets[3] === 0 &&
            hextets[4] === 0xffff &&
            hextets[5] === 0) ||
        (hextets[0] === 0x0064 &&
            hextets[1] === 0xff9b &&
            hextets[2] === 0 &&
            hextets[3] === 0 &&
            hextets[4] === 0 &&
            hextets[5] === 0)
    ) {
        return isRestrictedIPv4Octets(embeddedOctets(hextets[6], hextets[7]));
    }

    const [h0, h1, h2, h3] = hextets;
    if (h0 === 0x2002) {
        // 6to4 derives its destination from the embedded IPv4 address.
        return isRestrictedIPv4Octets(embeddedOctets(h1, h2));
    }

    return (
        (h0 & 0xfe00) === 0xfc00 || // Unique local
        (h0 & 0xffc0) === 0xfe80 || // Link-local
        (h0 & 0xffc0) === 0xfec0 || // Site-local
        (h0 & 0xff00) === 0xff00 || // Multicast
        (h0 === 0x0064 && h1 === 0xff9b && h2 === 1) || // Local-use NAT64
        (h0 === 0x0100 && h1 === 0 && h2 === 0 && h3 === 0) || // Discard-only
        (h0 === 0x2001 && (h1 <= 0x01ff || h1 === 0x0db8)) || // IETF protocol assignments and documentation
        (h0 === 0x3fff && h1 <= 0x0fff) || // Documentation
        h0 === 0x5f00 || // Segment routing
        (h0 === 0x2620 && h1 === 0x004f && h2 === 0x8000) // AS112 direct delegation
    );
}

/**
 * Restricts internal names and special-use address ranges for public proxy targets. Checks
 * embedded IPv4 addresses and canonicalizes non-standard IPv4 forms. Empty or unparseable
 * hostnames fail closed.
 */
export function isRestrictedNetworkHost(hostname: string): boolean {
    const normalized = normalizeHost(hostname);
    if (!normalized) {
        return true;
    }

    if (normalized.includes(":")) {
        return isRestrictedIPv6(normalized);
    }

    let canonical: string;
    try {
        canonical = new URL(`http://${normalized}`).hostname.toLowerCase().replace(/\.+$/, "");
    } catch {
        return true;
    }
    if (!canonical) {
        return true;
    }

    if (
        canonical === "localhost" ||
        canonical.endsWith(".localhost") ||
        canonical === "local" ||
        canonical.endsWith(".local") ||
        canonical === "internal" ||
        canonical.endsWith(".internal") ||
        !canonical.includes(".")
    ) {
        return true;
    }

    const octets = parseIPv4Octets(canonical);
    if (octets) {
        return isRestrictedIPv4Octets(octets);
    }

    return false;
}

/** Classifies an absolute URL as restricted for SSRF protection, failing closed on parse errors or non-HTTP(S) schemes. */
export function isRestrictedNetworkUrl(url: string): boolean {
    try {
        const parsed = new URL(url);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
            return true;
        }
        return isRestrictedNetworkHost(parsed.hostname);
    } catch {
        return true;
    }
}
