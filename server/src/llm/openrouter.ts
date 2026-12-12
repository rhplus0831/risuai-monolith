import { createHash } from "node:crypto";
import type { RequestContext } from "./context.ts";
import { messages } from "./messages.ts";

/**
 * Resolves OpenRouter's `risu/free` alias using the chat request's resolved key. Chat construction, provider
 * filters and SSE parsing belong to server/src/llm/openAI/requests.ts.
 */
type FreeOpenRouterModelResult = { ok: true; model: string } | { ok: false; reason: string };
type Discovery = { controller: AbortController; promise: Promise<FreeOpenRouterModelResult>; waiters: number };

const PICK_TTL_MS = 60_000;
const MAX_PICKS = 32;

/** One cache per request registry. Retain only the successful id per key digest, never the key or catalogue. */
export function createOpenRouterModelCache(now: () => number) {
    const picks = new Map<string, { model: string; expires: number }>();
    const pending = new Map<string, Discovery>();

    function refresh(digest: string, key: string): Discovery {
        const controller = new AbortController();
        const promise = discover(key, controller.signal)
            .then((result) => {
                if (result.ok && !controller.signal.aborted) {
                    if (picks.size >= MAX_PICKS) picks.delete(picks.keys().next().value!);
                    picks.set(digest, { model: result.model, expires: now() + PICK_TTL_MS });
                }
                return result;
            })
            .finally(() => {
                if (pending.get(digest)?.controller === controller) pending.delete(digest);
            });
        const entry = { controller, promise, waiters: 0 };
        pending.set(digest, entry);
        return entry;
    }

    return {
        async get(key: string, signal: AbortSignal): Promise<FreeOpenRouterModelResult> {
            signal.throwIfAborted();
            const digest = createHash("sha256").update(key).digest("hex");
            const pick = picks.get(digest);
            if (pick && pick.expires > now()) return { ok: true, model: pick.model };
            picks.delete(digest);

            // Stop cancels only this caller unless nobody else still needs the catalogue.
            const entry = pending.get(digest) ?? refresh(digest, key);
            entry.waiters++;
            return new Promise((resolve, reject) => {
                const abort = () => {
                    if (--entry.waiters === 0 && pending.get(digest) === entry) {
                        pending.delete(digest);
                        entry.controller.abort();
                    }
                    reject(signal.reason);
                };
                signal.addEventListener("abort", abort, { once: true });
                entry.promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
            });
        },
        clear() {
            picks.clear();
            for (const entry of pending.values()) entry.controller.abort();
            pending.clear();
        },
    };
}

/** Report discovery failures before the caller builds a chat request. The next attempt can try again. */
export async function getFreeOpenRouterModels(
    ctx: Pick<RequestContext, "signal" | "openRouterModels">,
    key: string,
): Promise<FreeOpenRouterModelResult> {
    try {
        return await (ctx.openRouterModels?.get(key, ctx.signal) ?? discover(key, ctx.signal));
    } catch (error) {
        return {
            ok: false,
            reason: messages.errors.openrouterFreeModelDiscoveryFailed(
                error instanceof Error ? error.message : String(error),
            ),
        };
    }
}

async function discover(key: string, signal: AbortSignal): Promise<FreeOpenRouterModelResult> {
    const response = await fetch("https://openrouter.ai/api/v1/models", {
        headers: {
            Authorization: "Bearer " + key,
            "Content-Type": "application/json",
        },
        signal,
    });
    if (!response.ok) {
        const body: any = await response.json().catch(() => null);
        return {
            ok: false,
            reason: messages.errors.openrouterFreeModelDiscoveryFailed(
                typeof body?.error?.message === "string" ? body.error.message : `HTTP ${response.status}`,
            ),
        };
    }
    const catalogue: any = await response.json();
    // Keep the first free model on a context-length tie, as a stable descending sort would.
    let best: { id: string; context_length: number } | undefined;
    for (const model of catalogue.data) {
        const price = (Number(model.pricing.prompt) * 3 + Number(model.pricing.completion)) / 4;
        if (price === 0 && (!best || Number(model.context_length) > Number(best.context_length))) best = model;
    }
    return typeof best?.id === "string" && best.id
        ? { ok: true, model: best.id }
        : { ok: false, reason: messages.errors.openrouterFreeModelUnavailable };
}
