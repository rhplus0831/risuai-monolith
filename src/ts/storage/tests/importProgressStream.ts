import { expect, vi } from "vitest";
import type { ServerImportOptions } from "../serverImportClient";

const encoder = new TextEncoder();
export const line = (value: unknown) => JSON.stringify(value) + "\n";

/** Hold back each import line until the client reports progress for the previous one. */
export function importProgressStream(count: number) {
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    let nextRead: (() => void) | undefined;
    // Disable prefetch so a pull after both chunks means the reader needs another line.
    const body = new ReadableStream<Uint8Array>(
        { start: (value) => (controller = value), pull: () => nextRead?.() },
        { highWaterMark: 0 },
    );
    const onProgress = vi.fn<NonNullable<ServerImportOptions["onProgress"]>>();

    async function finish<T>(importing: Promise<T>, bytes: Uint8Array, split: number) {
        const outcome = importing.then(
            (answer) => ({ answer }),
            (error: unknown) => ({ error }),
        );
        try {
            for (let done = 1; done <= count; done++) {
                const waiting = new Promise<void>((resolve) => (nextRead = resolve));
                const progress = encoder.encode(line({ done, total: count }));
                controller.enqueue(progress.slice(0, 5));
                controller.enqueue(progress.slice(5));
                const early = await Promise.race([waiting, outcome]);
                if (early && "error" in early) throw early.error;
                expect(early, "Import finished before its result line").toBeUndefined();
                expect(onProgress).toHaveBeenCalledTimes(done);
                expect(onProgress).toHaveBeenNthCalledWith(done, done, count);
            }

            controller.enqueue(bytes.slice(0, split));
            controller.enqueue(bytes.slice(split));
            controller.close();
            return await importing;
        } finally {
            controller.error(new Error("Import fixture closed"));
            await outcome;
        }
    }

    return { response: new Response(body), onProgress, finish };
}
