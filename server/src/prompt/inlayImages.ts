import { createHash } from "node:crypto";
import type { BigIntStats } from "node:fs";
import { withStorageFile } from "../routes/storage.ts";
import { createStringCache } from "./stringCache.ts";

type ImageSource = { hit: string } | { url: string; key?: string };

function version(stat: BigIntStats) {
    return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":");
}

function caches() {
    return {
        images: createStringCache({ maxBytes: 16 * 1024 ** 2, maxEntryBytes: 4 * 1024 ** 2 }),
        captions: createStringCache({ maxBytes: 1024 ** 2, maxEntryBytes: 4096 }),
    };
}

/** The server's fixed caption model consumes only the image bytes and MIME. Inlay ids can be rebound. */
export function createInlayImageCache(savePath: string) {
    let current = caches();
    return {
        async read(asset: string, mime: string, caption?: (dataUrl: string) => Promise<string>) {
            const { images, captions } = current;
            const target = caption ? captions : images;
            const type = caption ? "caption" : "image";
            const source = await withStorageFile<ImageSource>(savePath, asset, async (handle, stat) => {
                const before = version(stat);
                const key = createHash("sha256")
                    .update(JSON.stringify([asset, mime, before]))
                    .digest("hex");
                const hit = target.get(key);
                if (hit !== undefined) return { hit };
                const image = caption ? images.get(key) : undefined;
                if (image !== undefined) return { url: image, key };
                const bytes = await handle.readFile();
                const stable = before === version(await handle.stat({ bigint: true }));
                return { url: `data:${mime};base64,${bytes.toString("base64")}`, key: stable ? key : undefined };
            });
            if (!source) return null;
            if ("hit" in source) return { type, data: source.hit };
            // The handle has closed before inference starts. Failed captions stay retryable.
            const data = caption ? await caption(source.url) : source.url;
            if (source.key) target.set(source.key, data);
            return { type, data };
        },
        clear() {
            // A job that was still reading can only populate the old caches.
            current = caches();
        },
    };
}

export type InlayImageCache = ReturnType<typeof createInlayImageCache>;
