/**
 * Splits a provider response body into UTF-8 lines or blank-line-delimited SSE events. Each instance belongs to one
 * body so partial code points, unfinished lines, and unfinished events cannot leak into a tool follow-up. Callers
 * call `end` at EOF to flush any trailing unterminated data.
 */

/**
 * Incremental UTF-8 lines for one SSE response body; only the unfinished line is retained. One instance holds one
 * streaming decoder, so each response body (each tool follow-up's included) gets a fresh one. `end` flushes the
 * decoder and an unterminated final line; a trailing `\r` is dropped from every line.
 */
export class SseLines {
    private readonly decoder = new TextDecoder();
    private buffer = "";

    private takeLines(text: string): string[] {
        // Split only the newly decoded text, without rescanning the unfinished prefix.
        const lines = text.split("\n");
        lines[0] = this.buffer + lines[0];
        this.buffer = lines.pop() ?? "";
        return lines.map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
    }

    push(bytes: Uint8Array): string[] {
        return this.takeLines(this.decoder.decode(bytes, { stream: true }));
    }

    end(): string[] {
        const lines = this.takeLines(this.decoder.decode());
        if (this.buffer) {
            lines.push(this.buffer.endsWith("\r") ? this.buffer.slice(0, -1) : this.buffer);
            this.buffer = "";
        }
        return lines;
    }
}

/**
 * Incremental blank-line-delimited SSE event reader handling LF, CRLF, and standalone CR line endings (including
 * CRLF split across reads). Returns each completed event's `data:` field values in order, skipping events without
 * any `data:` field.
 */
export class SseEvents {
    private readonly decoder = new TextDecoder();
    private line = "";
    private dataLines: string[] = [];
    private sawCr = false;

    private finishLine(events: string[][]): void {
        const current = this.line;
        this.line = "";
        if (current === "") {
            if (this.dataLines.length > 0) {
                events.push(this.dataLines);
                this.dataLines = [];
            }
            return;
        }
        if (current.startsWith("data:")) {
            this.dataLines.push(current[5] === " " ? current.slice(6) : current.slice(5));
        }
    }

    private takeText(text: string): string[][] {
        const events: string[][] = [];
        let start = 0;
        if (this.sawCr) {
            this.sawCr = false;
            if (text.startsWith("\n")) start = 1;
        }
        for (let i = start; i < text.length; i++) {
            const code = text.charCodeAt(i);
            if (code !== 10 && code !== 13) continue;
            this.line += text.slice(start, i);
            this.finishLine(events);
            if (code === 13) {
                if (i + 1 < text.length && text.charCodeAt(i + 1) === 10) {
                    i++;
                } else if (i + 1 === text.length) {
                    this.sawCr = true;
                }
            }
            start = i + 1;
        }
        if (start < text.length) {
            this.line += text.slice(start);
        }
        return events;
    }

    push(bytes: Uint8Array): string[][] {
        return this.takeText(this.decoder.decode(bytes, { stream: true }));
    }

    end(): string[][] {
        const events = this.takeText(this.decoder.decode());
        this.sawCr = false;
        if (this.line !== "") {
            this.finishLine(events);
        }
        if (this.dataLines.length > 0) {
            events.push(this.dataLines);
            this.dataLines = [];
        }
        return events;
    }
}

/**
 * Parses one SSE event's `data:` field lines as a single joined JSON payload (or `[DONE]`). If a multi-line group
 * fails `JSON.parse` (for example, a malformed line missing its blank separator before the next event), falls back
 * to parsing each line independently so adjacent valid payloads are not lost.
 */
export function forEachSsePayload(
    dataLines: readonly string[],
    apply: (payload: unknown) => boolean,
    options: { onDone?: () => void; onMalformed?: () => void } = {},
): boolean {
    if (dataLines.length === 0) return false;
    const joined = dataLines.length === 1 ? dataLines[0] : dataLines.join("\n");
    if (joined.trim() === "[DONE]") {
        options.onDone?.();
        return true;
    }
    try {
        return apply(JSON.parse(joined));
    } catch {
        if (dataLines.length === 1) {
            options.onMalformed?.();
            return false;
        }
    }
    let applied = false;
    for (const raw of dataLines) {
        if (raw.trim() === "[DONE]") {
            options.onDone?.();
            return true;
        }
        try {
            applied = apply(JSON.parse(raw)) || applied;
        } catch {
            options.onMalformed?.();
        }
    }
    return applied;
}
