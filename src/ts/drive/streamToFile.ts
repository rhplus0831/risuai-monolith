import { alertError, alertWait } from "../alert";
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
 * writer cannot open ("Failed" is shown). A failed or cancelled download cancels the response and drops
 * the partial file, and throws.
 */
export async function streamToFile(
    response: Response,
    label: string,
    name: string,
    onChunk: (value: Uint8Array) => void = () => {},
    extension = "bin",
): Promise<boolean> {
    const reader = response.body!.getReader();
    const writer = new LocalWriter();
    let finished = false;
    try {
        if (!(await writer.init(name, [extension]))) {
            alertError("Failed");
            return false;
        }
        let total = 0;
        while (true) {
            const { value, done } = await reader.read();
            if (done) {
                break;
            }
            await writer.write(value);
            total += value.byteLength;
            onChunk(value);
            alertWait(`${label}... (${formatSize(total)})`);
        }
        await writer.close();
        finished = true;
        return true;
    } finally {
        if (!finished) {
            // A cancelled or failed download: stop the server's export stream and drop the partial file.
            await reader.cancel().catch(() => {});
            await writer.writer?.abort().catch(() => {});
        }
    }
}
