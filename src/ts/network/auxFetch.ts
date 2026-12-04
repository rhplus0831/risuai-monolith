import { RESOURCE_EPOCH_HEADER } from "../../../shared/resources.ts";
import { epochMismatch, getResourceEpoch } from "../storage/resourceClient";
import { addFetchLog } from "../globalApi.svelte";
import { authFetch } from "../storage/serverAuth";
import { waitForResourceFlush } from "../storage/resourceFlushWait";
import { assertSaveAdmission, awaitSecretWrites, flushResources } from "../storage/resourceSync.svelte";
import { bodyIntercepterStore } from "../stores.svelte";
import { language } from "src/lang";

/** Operations whose keys or targets come from the stored auxiliary settings. */
const auxiliarySettingsOps = new Set([
    "openai-tts-character",
    "elevenlabs-tts",
    "elevenlabs-voices",
    "novelai-tts",
    "huggingface-tts",
    "fishspeech-tts",
    "fishspeech-models",
    "stability-image",
    "fal-image",
    "wavespeed-models",
    "wavespeed-submit",
    "wavespeed-result",
    "voyage-embeddings",
    "voyage-contextual-embeddings",
    "deepl-translate",
    "deepl-free-translate",
    "google-search",
    "novelai-image",
    "openai-compat-image",
    "custom-embeddings",
    "deeplx-translate",
]);

/**
 * A call that uses a stored LLM or auxiliary credential, through `/proxy2`'s auxiliary operations
 * (`server/src/llm/auxOps.ts`): the server sends it to the operation's fixed or stored endpoint with the
 * stored key; the tab sends no key. The operation's method is kept (a GET carries no body).
 * With a profileId it first waits up to 30 seconds for resource writes (including the profile and named-key metadata),
 * sending `risu-aux-profile` for the discovery/account operations that support profile resolution.
 * Every flushing call refuses if that flush discarded an `llmSecrets/` write.
 * Auxiliary settings operations also wait up to 30 seconds for resource writes and refuse to send
 * if the credential or target settings were discarded or refused during that save. Character speech also checks
 * its character save and sends the URI-encoded id in `risu-aux-character`.
 * It then waits for credential writes this tab queued (a key entered just before is used), runs
 * the plugin body interceptors for `interceptor` as `globalFetch` does, and logs the request (its
 * headers carry no credential; the JWT is in the outer request only). Returns the `Response`; a
 * failed key save or a network error throws. An abort settles the call at once, even while it waits
 * for the save (which goes on), and no interceptor or request starts after it; nothing is sent once
 * saving has stopped for a restore. `beforeDispatch` checks abort and save admission again after
 * `src/ts/storage/serverAuth.ts` has authenticated and signed the request. The outer request carries
 * the loaded resource epoch. Only a server-marked EpochMismatch refusal halts saving through
 * `epochMismatch`; it never adopts that epoch or retries. Other 412 bodies remain unconsumed.
 */
export async function auxFetch(
    op: string,
    url: string,
    init: {
        method?: "GET" | "POST";
        headers?: Record<string, string>;
        /** A JSON value, a string, bytes, or `FormData` (sent with its own multipart boundary). */
        body?: unknown;
        signal?: AbortSignal;
        interceptor?: string;
        chatId?: string;
        /** Resolve discovery/account credentials through this stored model profile. */
        profileId?: string;
        /** Character whose stored speech endpoint and named credential are used. */
        characterId?: string;
    } = {},
): Promise<Response> {
    const signal = init.signal;
    const checkAbort = () => {
        if (signal?.aborted) {
            throw signal.reason ?? new DOMException("Aborted", "AbortError");
        }
    };
    checkAbort();
    const profileId = init.profileId;
    const auxiliarySettings = auxiliarySettingsOps.has(op);
    if (profileId !== undefined || auxiliarySettings) {
        const result = await waitForResourceFlush(flushResources(), signal);
        checkAbort();
        if (
            result.discarded.some((key) => key.startsWith("llmSecrets/")) ||
            (auxiliarySettings &&
                [...result.discarded, ...result.refused].some(
                    (key) =>
                        key === "secrets/main" ||
                        (op === "novelai-image" && key === "memoryTranslateMedia/main") ||
                        (op === "openai-tts-character" &&
                            (key === "credentials/main" || key === `characters/${init.characterId}`)),
                ))
        ) {
            throw new Error(language.auxSettingsSaveFailed);
        }
    }
    await untilAborted(awaitSecretWrites(), signal);
    const method = init.method ?? "POST";
    const headers: Record<string, string> = { ...(init.headers ?? {}) };
    let body: unknown = init.body;
    if (init.interceptor) {
        for (const interceptor of bodyIntercepterStore) {
            checkAbort();
            try {
                body =
                    (await untilAborted(Promise.resolve(interceptor.callback(body, init.interceptor)), signal)) || body;
            } catch (error) {
                checkAbort();
                console.error(error);
            }
        }
    }
    let payload: BodyInit | undefined;
    if (method === "GET") {
        payload = undefined;
    } else if (body instanceof FormData) {
        // Serialized once, so the upstream gets the same bytes and the boundary that names them.
        const serialized = new Request("http://localhost/", { method: "POST", body });
        headers["Content-Type"] = serialized.headers.get("content-type") ?? "multipart/form-data";
        payload = new Uint8Array(await untilAborted(serialized.arrayBuffer(), signal));
    } else if (body instanceof Uint8Array || body instanceof ArrayBuffer || typeof body === "string") {
        payload = body as BodyInit;
    } else if (body !== undefined) {
        headers["Content-Type"] ??= "application/json";
        payload = JSON.stringify(body);
    }
    const beforeDispatch = () => {
        checkAbort();
        assertSaveAdmission();
    };
    beforeDispatch();
    const response = await untilAborted(
        authFetch(
            "/proxy2",
            {
                method,
                headers: {
                    "risu-url": encodeURIComponent(url),
                    "risu-header": encodeURIComponent(JSON.stringify(headers)),
                    "risu-aux-op": op,
                    [RESOURCE_EPOCH_HEADER]: getResourceEpoch(),
                    ...(init.characterId !== undefined
                        ? { "risu-aux-character": encodeURIComponent(init.characterId) }
                        : {}),
                    ...(profileId !== undefined ? { "risu-aux-profile": profileId } : {}),
                    ...(payload !== undefined ? { "Content-Type": "application/octet-stream" } : {}),
                },
                body: payload,
                signal: init.signal,
            },
            { beforeDispatch },
        ),
        signal,
    );
    if (response.status === 412 && response.headers.get("risu-aux-refusal") === "epoch") {
        const body = await untilAborted(
            response
                .clone()
                .json()
                .catch(() => null),
            signal,
        );
        if (body?.error === "EpochMismatch") {
            throw epochMismatch(body.epoch ?? "");
        }
    }
    addFetchLog({
        body: typeof payload === "string" ? payload : payload === undefined ? "" : `(${op} body)`,
        headers,
        response: `${op}: ${response.status}`,
        success: response.ok,
        url,
        resType: "text",
        chatId: init.chatId,
        status: response.status,
    });
    return response;
}

/** `promise`, or a rejection with the abort reason as soon as `signal` aborts (`promise` goes on). */
function untilAborted<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
    if (!signal) {
        return promise;
    }
    return new Promise<T>((resolve, reject) => {
        const onAbort = () => reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
        // Observed first, in every case, so a rejection after the abort is never unhandled.
        promise.then(
            (value) => {
                signal.removeEventListener("abort", onAbort);
                resolve(value);
            },
            (error) => {
                signal.removeEventListener("abort", onAbort);
                reject(error);
            },
        );
        if (signal.aborted) {
            onAbort();
            return;
        }
        signal.addEventListener("abort", onAbort, { once: true });
    });
}

/**
 * `auxFetch` answered as `globalFetch` answers (`{ ok, data, status }`): a JSON body parsed, any
 * other text as it is; a failed key save or a network error is `ok: false` with its message.
 * An abort rejects with `init.signal`'s reason, including while the response body is read.
 */
export async function auxFetchJson(
    op: string,
    url: string,
    init: Parameters<typeof auxFetch>[2] = {},
): Promise<{ ok: boolean; data: any; status: number }> {
    let response: Response;
    try {
        response = await auxFetch(op, url, init);
        init.signal?.throwIfAborted();
    } catch (error) {
        init.signal?.throwIfAborted();
        return { ok: false, data: `${error}`, status: 400 };
    }
    let text: string;
    try {
        text = await response.text();
        init.signal?.throwIfAborted();
    } catch (error) {
        init.signal?.throwIfAborted();
        throw error;
    }
    try {
        return { ok: response.ok, data: JSON.parse(text), status: response.status };
    } catch {
        return { ok: false, data: text, status: response.status };
    }
}
