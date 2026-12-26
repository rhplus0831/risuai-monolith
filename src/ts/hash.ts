/** Return the SHA-256 digest of the supplied bytes as lowercase hex. */
export async function hasher(data: Uint8Array) {
    return Buffer.from(await crypto.subtle.digest("SHA-256", data as any)).toString("hex");
}
