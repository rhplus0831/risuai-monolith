// @vitest-environment node
import { expect, it } from "vitest";
import { forEachSsePayload, SseEvents, SseLines } from "../llm/sseLines.ts";

it("returns only newly completed lines and flushes the unfinished suffix once", () => {
    const lines = new SseLines();
    const encode = (text: string) => new TextEncoder().encode(text);
    expect(lines.push(encode("data:A\r"))).toEqual([]);
    expect(lines.push(encode("\n\n: comment\ndata:B"))).toEqual(["data:A", "", ": comment"]);
    // The pending prefix and decoder must both survive arbitrarily small reads.
    const character = encode("🙂");
    for (const byte of character) expect(lines.push(Uint8Array.of(byte))).toEqual([]);
    expect(lines.push(encode("\nfinal\r"))).toEqual(["data:B🙂"]);
    expect(lines.end()).toEqual(["final"]);
    expect(lines.end()).toEqual([]);

    const terminated = new SseLines();
    expect(terminated.push(encode("one\n"))).toEqual(["one"]);
    expect(terminated.end()).toEqual([]);
});

it("frames blank-line-delimited SSE events across LF, split CRLF, standalone CR, and EOF", () => {
    const encode = (text: string) => new TextEncoder().encode(text);
    const events = new SseEvents();
    const collected: string[][] = [];
    const wire = ': keepalive\r\nevent: message\r\ndata: {"a":\r\ndata: 1}\r\n\r\ndata:two\rdata:three\r\rdata:final\r';
    for (const byte of encode(wire)) {
        collected.push(...events.push(Uint8Array.of(byte)));
    }
    expect(collected).toEqual([
        ['{"a":', "1}"],
        ["two", "three"],
    ]);
    expect(events.end()).toEqual([["final"]]);
    expect(events.end()).toEqual([]);
});

it("parses multi-line JSON payloads, [DONE], and isolates malformed lines mixed without blank separators", () => {
    const seen: unknown[] = [];
    let done = 0;
    let malformed = 0;
    const apply = (value: unknown) => {
        seen.push(value);
        return true;
    };
    const options = { onDone: () => done++, onMalformed: () => malformed++ };

    expect(forEachSsePayload(['{"choices":', '[{"delta":{"content":"Hi"}}]}'], apply, options)).toBe(true);
    expect(seen).toEqual([{ choices: [{ delta: { content: "Hi" } }] }]);
    expect(malformed).toBe(0);

    seen.length = 0;
    expect(forEachSsePayload(["{broken", '{"ok":1}', "[DONE]", '{"after":2}'], apply, options)).toBe(true);
    expect(seen).toEqual([{ ok: 1 }]);
    expect(done).toBe(1);
    expect(malformed).toBe(1);
});
