// Keep sign-in storage independent of the UI and live records so boot can read while they load.
/** Opens IndexedDB `DPoPDB` v1; creates store `name || "DPoPStore"` only on upgrade, not on later opens. */
export function openKeypairStoreDB(name: string): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open("DPoPDB", 1);

        request.onupgradeneeded = (event) => {
            const db = (event.target as IDBOpenDBRequest).result;
            if (!db.objectStoreNames.contains(name || "DPoPStore")) {
                db.createObjectStore(name || "DPoPStore");
            }
        };

        request.onsuccess = (event) => resolve((event.target as IDBOpenDBRequest).result);
        request.onerror = (event) => reject((event.target as IDBOpenDBRequest).error);
    });
}

/**
 * Stores `{ privateKey, publicKey }` CryptoKeys as supplied under key `dpop` in `DPoPDB` v1, store
 * `name || "DPoPStore"`. Preserve the signing private key's non-extractability: `src/ts/storage/serverAuth.ts`
 * generates it with extractable false and uses store `node`; `public/sw.js` reads that same layout.
 */
export async function saveKeypairStore(name: string, keyPair: CryptoKeyPair) {
    const db = await openKeypairStoreDB(name);
    return new Promise((resolve, reject) => {
        const tx = db.transaction(name || "DPoPStore", "readwrite");
        const store = tx.objectStore(name || "DPoPStore");

        const data = {
            privateKey: keyPair.privateKey,
            publicKey: keyPair.publicKey,
        };

        store.put(data, "dpop");
        tx.oncomplete = () => resolve(true);
        tx.onabort = () => reject(tx.error);
    }).finally(() => db.close());
}

/** Reads `DPoPDB` v1 / `name || "DPoPStore"` / `dpop` as a CryptoKeyPair, null if absent; IDB errors reject. */
export async function getKeypairStore(name: string): Promise<CryptoKeyPair | null> {
    const db = await openKeypairStoreDB(name);
    return new Promise<CryptoKeyPair | null>((resolve, reject) => {
        const tx = db.transaction(name || "DPoPStore", "readonly");
        const store = tx.objectStore(name || "DPoPStore");
        const request = store.get("dpop");

        request.onsuccess = (event) => {
            const result = (event.target as IDBRequest).result;
            if (result) {
                resolve({
                    privateKey: result.privateKey,
                    publicKey: result.publicKey,
                } as CryptoKeyPair);
            } else {
                resolve(null);
            }
        };

        request.onerror = (event) => reject((event.target as IDBRequest).error);
    }).finally(() => db.close());
}

/** Unpadded byte encoding used for JWT segments by `src/ts/storage/serverAuth.ts`. */
export function base64url(source: Uint8Array | ArrayBuffer): string {
    const bytes = source instanceof ArrayBuffer ? new Uint8Array(source) : source;
    let encodedSource = btoa(String.fromCharCode.apply(null, [...bytes]))
        .replace(/=+$/, "")
        .replace(/\+/g, "-")
        .replace(/\//g, "_");
    return encodedSource;
}
