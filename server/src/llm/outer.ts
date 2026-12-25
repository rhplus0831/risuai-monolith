import { risuEscape, risuUnescape } from "../../../shared/cbs/evaluator.ts";
import type { ModelModeExtended, RequestArgs, StreamResponseChunk } from "../../../shared/llm/request.ts";
import { responseRejection, type MinResponseLengthField } from "../../../shared/llm/responseChecks.ts";
import type { OpenAIChat } from "../../../shared/openai.ts";
import type { requestDataResponse } from "./request.ts";
import type { RequestDb } from "./settings.ts";
import { answerEnd, hasNoRetry } from "./shared.ts";

/**
 * Wraps server request attempts with the client's retry and hook ordering, used by job, Lua, memory, and translation
 * callers around `server/src/llm/requests.ts`. It clones/unescapes the prompt once, then runs before-replacers, the
 * request trigger, the attempt, success escaping, after-replacers, response checks, and failure retries in that order.
 * Prompt changes survive retries. Ordinary trigger errors log and continue; fatal trigger errors and other hook or
 * attempt throws propagate. Abort returns an `Aborted` failure when observed between attempts/after an attempt.
 * Only successes get escaping, after-replacers, and response checks (banned script and minimum length, through
 * `shared/llm/responseChecks.ts`); a `previewBody` request skips the checks, since its success is a request body or
 * a diagnostic, not an answer. A stream returns to the caller immediately only if the caller asked for one.
 */

const yieldTurn = () => new Promise<void>((resolve) => setImmediate(resolve));

/**
 * The text of a stream of cumulative snapshots: the last snapshot's first key, which is the whole reply. An abort of
 * `signal` cancels the stream and the read ends with the text so far; a stream error rejects.
 */
export async function collectStreamingText(
    stream: ReadableStream<StreamResponseChunk>,
    signal?: AbortSignal,
): Promise<string> {
    return (await collectStream(stream, signal)).text;
}

/** `collectStreamingText` with the end reason of the last snapshot. */
async function collectStream(stream: ReadableStream<StreamResponseChunk>, signal?: AbortSignal) {
    const reader = stream.getReader();
    const onAbort = () => {
        reader.cancel(signal?.reason).catch(() => {});
    };
    let lastChunk = "";
    let endReason: string | undefined;
    const collected = () => ({ text: lastChunk, ...answerEnd(endReason) });
    try {
        if (signal?.aborted) {
            onAbort();
            return collected();
        }
        signal?.addEventListener("abort", onAbort, { once: true });
        while (true) {
            const { done, value } = await reader.read();
            if (value) {
                const firstKey = Object.keys(value)[0];
                if (firstKey) {
                    lastChunk = (value as Record<string, string>)[firstKey] ?? lastChunk;
                }
                endReason = value["__endReason"];
            }
            if (done) {
                break;
            }
        }
    } finally {
        signal?.removeEventListener("abort", onAbort);
        reader.releaseLock();
    }
    return collected();
}

/**
 * A streamed answer read to its end as a buffered one: a `success` with the last snapshot's text, or a `fail` with the
 * stream's error text. Its `model`, `special`, and `request` carry over.
 */
async function bufferStreamedAnswer(
    da: Extract<requestDataResponse, { type: "streaming" }>,
    signal: AbortSignal,
): Promise<requestDataResponse> {
    const { result: stream, ...fields } = da;
    try {
        const { text, ...end } = await collectStream(stream, signal);
        return { ...fields, type: "success", result: text, ...end };
    } catch (error) {
        return {
            ...fields,
            type: "fail",
            result: error instanceof Error ? error.message : `${error}`,
            ...(hasNoRetry(error) ? { noRetry: true } : {}),
        };
    }
}

/** What the outer loop calls; every hook it lacks is skipped. */
export type OuterRequestDeps = {
    db: Pick<RequestDb, "requestRetrys" | "antiServerOverloads" | "banCharacterset" | MinResponseLengthField>;
    signal: AbortSignal;
    /** One attempt (`requestChatDataMain`) with the mode's own model. */
    attempt: (arg: RequestArgs) => Promise<requestDataResponse>;
    /**
     * Optional fallback profile id tried once after the primary fails (exhausted retries or a provider
     * `noRetry` error), unless the failure carries `noFallback`, the request is a preview, or aborted.
     */
    fallbackProfileId?: string;
    /** Reports immediately before a re-sent attempt; the retry budget is not a request count. */
    reportRetry?: () => void;
    /**
     * This call re-sends a request whose answer its caller rejected (a streamed reply that failed the response
     * checks), so its first attempt is a re-sent one too and is reported through `reportRetry`.
     */
    resent?: true;
    /** The plugins' `replacerbeforeRequest` hooks, in order (a job's channel callback). */
    beforeRequest?: (formated: OpenAIChat[], model: ModelModeExtended) => Promise<OpenAIChat[]>;
    /** The plugins' `replacerafterRequest` hooks, in order. */
    afterRequest?: (text: string, model: ModelModeExtended) => Promise<string>;
    /** The `request` trigger over the messages (the job's trigger runtime). */
    requestTrigger?: (formated: OpenAIChat[]) => Promise<OpenAIChat[]>;
    /**
     * Whether a `requestTrigger` failure ends the request (the job's fatal failure or abort) instead
     * of the client's log-and-continue.
     */
    isFatal?: (error: unknown) => boolean;
};

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
        if (signal.aborted) {
            resolve();
            return;
        }
        const timer = setTimeout(done, ms);
        function done() {
            clearTimeout(timer);
            signal.removeEventListener("abort", done);
            resolve();
        }
        signal.addEventListener("abort", done, { once: true });
    });
}

/**
 * Server counterpart of the tab's `requestChatData`. It shares the retry policy (`requestRetrys`,
 * `antiServerOverloads` after a server error), plugin replacers and response checks, and also handles
 * the character's `request` trigger and output escaping. Tools are the caller's (`arg.tools`).
 * The loop yields a turn of the event loop before every attempt.
 * The response checks (`responseRejection` of `shared/llm/responseChecks.ts`: a banned script of `banCharacterset`,
 * then the minimum length of the request's kind, which a continue request skips) read a buffered success after
 * escaping and the after-replacers. A rejected answer becomes an ordinary failure with the rejection as its text, so
 * it uses one retry of `requestRetrys` and is returned once they run out. A `previewBody` request skips the checks:
 * its success is a redacted request body or a diagnostic, not an answer. A `multiline` answer is not checked.
 * `escape` clears `useStreaming` and `forceStreaming`. Without either, an attempt that streams anyway (a plugin
 * provider) is read to its last snapshot and continues as a buffered success (escaping, after-replacers, response
 * checks) or, for a stream error, as an ordinary failure. A stream the caller asked for returns as it is, unchecked.
 * `deps.reportRetry` runs right before every attempt after the first, once that turn's abort check, replacers, and
 * trigger are through, so only an attempt that goes out is reported. With `deps.resent` (the caller sends again a
 * request whose streamed answer it rejected) the first attempt is reported in the same place.
 */
function cloneMessages(messages: readonly OpenAIChat[]): OpenAIChat[] {
    return messages.map((message) => {
        const copy = { ...message };
        if (message.attr) copy.attr = message.attr.slice();
        if (message.thoughts) copy.thoughts = message.thoughts.slice();
        if (message.multimodals) copy.multimodals = message.multimodals.map((media) => ({ ...media }));
        return copy;
    });
}

export async function requestChatDataOuter(
    input: RequestArgs & { escape?: boolean },
    model: ModelModeExtended,
    deps: OuterRequestDeps,
): Promise<requestDataResponse> {
    const { db } = deps;
    const { escape, ...arg } = input;
    let da: requestDataResponse;
    let trys = 0;
    let onFallback = false;
    let activeProfileId = arg.profileId;
    // A re-sent call's first attempt is already a retry of the caller's request.
    let attempted = deps.resent === true;

    if (escape) {
        arg.useStreaming = false;
        arg.forceStreaming = false;
    }

    // Detach mutable prompt fields for the hooks without serializing the text and base64 strings.
    // requestChatDataMain clones the resulting prompt for each provider attempt.
    const baseFormated = arg.formated.map((message) => {
        const copy = { ...message, content: risuUnescape(message.content) };
        if (message.attr) copy.attr = message.attr.slice();
        if (message.thoughts) copy.thoughts = message.thoughts.slice();
        if (message.multimodals) copy.multimodals = message.multimodals.map((media) => ({ ...media }));
        return copy;
    });
    arg.formated = cloneMessages(baseFormated);

    const switchToFallback = (failed: requestDataResponse): boolean => {
        if (
            onFallback ||
            !deps.fallbackProfileId ||
            arg.previewBody ||
            deps.signal.aborted ||
            (failed.type === "fail" && failed.noFallback)
        ) {
            return false;
        }
        onFallback = true;
        trys = 0;
        activeProfileId = deps.fallbackProfileId;
        arg.formated = cloneMessages(baseFormated);
        return true;
    };

    while (true) {
        await yieldTurn();
        if (deps.signal.aborted) {
            return { type: "fail", result: "Aborted" };
        }

        if (deps.beforeRequest) {
            arg.formated = await deps.beforeRequest(arg.formated, model);
        }

        if (deps.requestTrigger) {
            try {
                const got = await deps.requestTrigger(arg.formated);
                if (!got || !Array.isArray(got)) {
                    throw new Error("Invalid return");
                }
                arg.formated = got;
            } catch (error) {
                if (deps.isFatal?.(error)) {
                    throw error;
                }
                console.error(error);
            }
        }

        if (attempted && !deps.signal.aborted) {
            deps.reportRetry?.();
        }
        attempted = true;
        da = await deps.attempt({
            ...arg,
            ...(activeProfileId !== undefined ? { profileId: activeProfileId } : {}),
        });

        if (deps.signal.aborted) {
            return { type: "fail", result: "Aborted" };
        }

        if (da.type === "streaming" && !arg.useStreaming && !arg.forceStreaming) {
            // Reading it to its end also releases the job's request.
            da = await bufferStreamedAnswer(da, deps.signal);
            if (deps.signal.aborted) {
                return { type: "fail", result: "Aborted" };
            }
        }

        if (da.type === "success" && escape) {
            da.result = risuEscape(da.result);
        }

        if (da.type === "success" && deps.afterRequest) {
            da.result = await deps.afterRequest(da.result, model);
        }

        if (da.type === "success" && !arg.previewBody) {
            const { result, ...fields } = da;
            const rejection = responseRejection(result, db, { mode: model, continue: arg.continue });
            if (rejection !== null) {
                da = { ...fields, type: "fail", result: rejection };
            }
        }

        // A text the app needs whole would be cut off, and paid for, again. A chat reply is asked for again.
        if (da.type !== "fail" || (da.endReason === "length" && model !== "model")) {
            return da;
        }

        if (da.noRetry) {
            if (switchToFallback(da)) {
                continue;
            }
            return da;
        }

        if (da.failByServerError) {
            await abortableSleep(1000, deps.signal);
            if (db.antiServerOverloads) {
                trys -= 0.5; // reduce trys by 0.5, so that it will retry twice as much
            }
        }

        trys += 1;
        if (trys > db.requestRetrys) {
            if (switchToFallback(da)) {
                continue;
            }
            return da;
        }
    }
}
