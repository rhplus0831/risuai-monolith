import { Duplex } from "node:stream";
import { promisify } from "node:util";
import zlib from "node:zlib";
import type { Context } from "hono";

/**
 * JSON answers compressed for the client, including resource reads whose boot read reaches tens of MB
 * on asset-heavy modules. zstd level 1 when the request accepts it, else gzip level 1, both on
 * the zlib thread pool so a large body does not block the event loop. A streamed JSON answer whose
 * route negotiates the coding itself goes through `compressedStream`; the other streams, the event
 * socket and the proxies never go through here.
 */

/** JSON text shorter than this in UTF-8 bytes is sent as is: compressing it saves little. */
export const COMPRESS_MIN_BYTES = 32 * 1024;

/** Supported compressed JSON response codings. */
export type ResponseEncoding = "zstd" | "gzip";

const zstdCompress = promisify(zlib.zstdCompress);
const gzipCompress = promisify(zlib.gzip);
const zstdOptions = { params: { [zlib.constants.ZSTD_c_compressionLevel]: 1 } };
const gzipOptions = { level: 1 };

/**
 * A stream's input reaches its compressor in batches of at least this many bytes: every write is a
 * round trip to the zlib thread pool, which dominates when the source yields many small chunks.
 */
const COMPRESS_BATCH_BYTES = 64 * 1024;

/**
 * The coding for an `Accept-Encoding` header: null (identity) when identity ranks above both
 * codings, else `zstd` when accepted and not ranked below `gzip`, else `gzip` when accepted, else
 * null. A coding's quality is its own entry's, else `*`'s, else 0. Identity's is its own entry's, else
 * `*`'s (so `*;q=0.5` ranks it with the codings and `*;q=0` refuses it), else 1: a header that names
 * neither leaves identity fully acceptable, and it then outranks a coding below `q=1`. An entry
 * without `q` has quality 1; a `q` that is not a number from 0 to 1 (a bare `q`, `q=`, `q=abc`,
 * `q=2`, `q=-0.5`) makes its entry's quality 0, which refuses that coding as `q=0` does. The first
 * entry of a coding named twice wins. With neither coding acceptable the answer is identity even
 * when `identity;q=0` refuses it: RFC 9110 §12.1 lets a server disregard the field instead of
 * answering 406.
 */
export function pickEncoding(header: string | undefined): ResponseEncoding | null {
    if (!header) {
        return null;
    }
    const quality = new Map<string, number>();
    for (const entry of header.split(",")) {
        const [name, ...params] = entry.split(";").map((part) => part.trim());
        const coding = name.toLowerCase();
        if (coding === "" || quality.has(coding)) {
            continue;
        }
        let q = 1;
        for (const param of params) {
            if (/^q(?:\s*=|\s*$)/i.test(param)) {
                const match = /^q\s*=\s*(\d+(?:\.\d*)?|\.\d+)$/i.exec(param);
                const value = match ? Number(match[1]) : NaN;
                q = Number.isFinite(value) && value >= 0 && value <= 1 ? value : 0;
                break;
            }
        }
        quality.set(coding, q);
    }
    const wildcard = quality.get("*");
    const zstd = quality.get("zstd") ?? wildcard ?? 0;
    const gzip = quality.get("gzip") ?? wildcard ?? 0;
    const identity = quality.get("identity") ?? wildcard ?? 1;
    if (identity > Math.max(zstd, gzip)) {
        return null;
    }
    if (zstd > 0 && zstd >= gzip) {
        return "zstd";
    }
    return gzip > 0 ? "gzip" : null;
}

/**
 * `c.json(value, status)` (status 200 by default, or 202), compressed per the request's `Accept-Encoding`
 * when the text reaches `COMPRESS_MIN_BYTES`. Always adds `Vary: Accept-Encoding`; headers other
 * middleware sets after the handler (`Cache-Control`, rate limits, `Connection`) are kept.
 */
export async function compressedJson(c: Context, value: unknown, status: 200 | 202 = 200): Promise<Response> {
    return compressedJsonText(c, JSON.stringify(value), status);
}

/** The same negotiation for routes that already serialized their answer to enforce a byte limit. */
export async function compressedJsonText(c: Context, text: string, status: 200 | 202 = 200): Promise<Response> {
    c.header("Vary", "Accept-Encoding", { append: true });
    // UTF-8 never takes fewer bytes than UTF-16 code units, so only a short text needs counting.
    const large = text.length >= COMPRESS_MIN_BYTES || Buffer.byteLength(text) >= COMPRESS_MIN_BYTES;
    const encoding = large ? pickEncoding(c.req.header("accept-encoding")) : null;
    if (encoding === null) {
        return c.body(text, status, { "Content-Type": "application/json" });
    }
    const input = Buffer.from(text);
    const output =
        encoding === "zstd" ? await zstdCompress(input, zstdOptions) : await gzipCompress(input, gzipOptions);
    return c.body(new Uint8Array(output.buffer, output.byteOffset, output.byteLength), status, {
        "Content-Type": "application/json",
        "Content-Encoding": encoding,
        "Content-Length": String(output.byteLength),
    });
}

/** Joins chunks until `COMPRESS_BATCH_BYTES` are held; the end of the input sends the rest. */
function batches(): TransformStream<Uint8Array, Uint8Array> {
    let held: Uint8Array[] = [];
    let bytes = 0;
    const take = () => {
        // An exchange or page can already fill a batch. Its producer never reuses its buffer.
        const batch = held.length === 1 ? held[0] : Buffer.concat(held, bytes);
        held = [];
        bytes = 0;
        return batch;
    };
    return new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
            held.push(chunk);
            bytes += chunk.byteLength;
            if (bytes >= COMPRESS_BATCH_BYTES) controller.enqueue(take());
        },
        flush(controller) {
            if (bytes > 0) controller.enqueue(take());
        },
    });
}

/**
 * `source` compressed with `encoding` at level 1 while it is read, for a streamed answer the caller
 * labels `Content-Encoding: <encoding>`. The compressor reads `source` only as fast as the returned
 * stream is read, up to one batch and the streams' high-water marks, and keeps reading while a
 * chunk yields no output yet (a batch is still filling, or zstd holds input until a block fills).
 *
 * The returned stream owns the end of the transfer, because `source` ends while compressed output
 * is still unread: `finish` runs once, when the output was read to its end, when the reader
 * cancelled, when `source` or the compressor failed, or when `signal` aborted. A failure errors the
 * output with its error and an abort with `signal.reason`, both at once, even while nobody reads or
 * after `source` ended, so a stalled reader is cut off and never takes a cut body for a whole one.
 * Each of these ends also destroys the compressor and cancels `source`.
 */
export function compressedStream(
    source: ReadableStream<Uint8Array>,
    encoding: ResponseEncoding,
    signal: AbortSignal,
    finish: () => void,
): ReadableStream<Uint8Array> {
    const compressor = encoding === "zstd" ? zlib.createZstdCompress(zstdOptions) : zlib.createGzip(gzipOptions);
    // The pipes cancel `source` when the compressor is destroyed and destroy the compressor when
    // `source` fails; their own promises are already handled by `pipeThrough`.
    const reader = source.pipeThrough(batches()).pipeThrough<Uint8Array>(Duplex.toWeb(compressor)).getReader();
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    let ended = false;
    const end = (reason?: unknown) => {
        ended = true;
        signal.removeEventListener("abort", abort);
        void reader.cancel(reason).catch(() => {});
        compressor.destroy();
        finish();
    };
    const fail = (error: unknown) => {
        if (!ended) {
            controller.error(error);
            end(error);
        }
    };
    const abort = () => fail(signal.reason);
    return new ReadableStream<Uint8Array>({
        start(value) {
            controller = value;
            signal.addEventListener("abort", abort, { once: true });
            if (signal.aborted) abort();
            // A failure ends the transfer at once, also while a chunk waits unread and nothing is pulled.
            void reader.closed.catch(fail);
        },
        async pull() {
            try {
                const next = await reader.read();
                if (ended) return;
                if (next.done) {
                    controller.close();
                    end();
                } else controller.enqueue(next.value);
            } catch (error) {
                fail(error);
            }
        },
        cancel(reason) {
            if (!ended) end(reason);
        },
    });
}
