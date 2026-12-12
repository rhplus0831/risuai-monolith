import { alertClear, alertError, alertWait, type alertData } from "../alert";
import { LocalWriter } from "../globalApi.svelte";

/**
 * Downloads streamed into a file through `LocalWriter`: the backup archives and the RisuAI-compatible
 * backup (`backuplocal.ts`), and the chat history file (`src/ts/checkpoints/chatHistory.svelte.ts`).
 */

function formatSize(bytes: number) {
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Streams a download into a file `LocalWriter` saves as `<name>.<extension>` (`.bin` by default), with
 * the written size in a wait alert, and hands each chunk to `onChunk` after it is written. False when the
 * writer cannot open ("Failed" is shown). Cancel returns null. Failures throw. Both stop the server's
 * stream and abort the partial download.
 */
export async function streamToFile(
    response: Response,
    label: string,
    name: string,
    onChunk: (value: Uint8Array) => void = () => {},
    extension = "bin",
): Promise<boolean | null> {
    const reader = response.body!.getReader();
    const writer = new LocalWriter();
    const cancellation = new AbortController();
    let installed: alertData | undefined;
    let closing = false;
    function cancel() {
        if (closing || cancellation.signal.aborted) return;
        cancellation.abort();
        void reader.cancel().catch(() => {});
        void writer.writer?.abort().catch(() => {});
    }
    const show = (message: string) =>
        alertWait(
            message,
            (data) => {
                installed = data;
            },
            cancel,
            { keepAcrossDialogs: true },
        );
    let finished = false;
    try {
        show(`${label}...`);
        if (!(await writer.init(name, [extension], cancellation.signal))) {
            alertError("Failed");
            return false;
        }
        let total = 0;
        while (true) {
            const { value, done } = await reader.read();
            cancellation.signal.throwIfAborted();
            if (done) break;
            await writer.write(value);
            cancellation.signal.throwIfAborted();
            total += value.byteLength;
            onChunk(value);
            show(`${label}... (${formatSize(total)})`);
        }
        closing = true;
        await writer.close();
        finished = true;
        return true;
    } catch (error) {
        if (cancellation.signal.aborted) return null;
        throw error;
    } finally {
        if (installed) alertClear(installed);
        if (!finished && !cancellation.signal.aborted) {
            await reader.cancel().catch(() => {});
            await writer.writer?.abort().catch(() => {});
        }
    }
}
