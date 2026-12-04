import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { languageEnglish } from "src/lang/en";
import * as resourceFlushWait from "../storage/resourceFlushWait";
import { getResourceEpoch, setEpochMismatchListener, setResourceEpoch } from "../storage/resourceClient";

// `auxFetch`, the browser's transport for a call that uses a stored LLM credential through
// `/proxy2`'s auxiliary operations. It waits for the queued credential writes first (a failed save
// fails the call), keeps the operation's method (a GET carries no body), runs the plugin body
// interceptors, serializes a `FormData` body once with its boundary, puts the JWT in the outer
// request only (`authFetch`), checks abort and save admission right before the request goes out
// (`beforeDispatch`), settles at once on an abort at any stage without starting a later interceptor
// or the request, leaves no rejection unobserved, and logs the request without any credential.

const { deps } = vi.hoisted(() => ({
    deps: {
        authFetch: vi.fn(),
        awaitSecretWrites: vi.fn<typeof import("../storage/resourceSync.svelte").awaitSecretWrites>(),
        flushResources: vi.fn<typeof import("../storage/resourceSync.svelte").flushResources>(),
        assertSaveAdmission: vi.fn<typeof import("../storage/resourceSync.svelte").assertSaveAdmission>(),
        addFetchLog: vi.fn(),
        interceptors: [] as { id: string; callback: (body: any, type: string) => Promise<any> }[],
    },
}));

vi.mock("../storage/serverAuth", () => ({
    authFetch: (...args: unknown[]) => deps.authFetch(...args),
}));
vi.mock("../storage/resourceSync.svelte", async () =>
    (await import("../tests/bootMocks")).createBootMock("resourceSync", {
        awaitSecretWrites: () => deps.awaitSecretWrites(),
        flushResources: () => deps.flushResources(),
        assertSaveAdmission: () => deps.assertSaveAdmission(),
    }),
);
vi.mock("../globalApi.svelte", async () =>
    (await import("../tests/globalApiMock")).createGlobalApiMock({
        addFetchLog: (entry: unknown) => deps.addFetchLog(entry),
    }),
);
vi.mock("../stores.svelte", async () =>
    (await import("src/ts/tests/storesMock")).createStoresMock({
        bodyIntercepterStore: deps.interceptors,
    }),
);

import { auxFetch, auxFetchJson } from "./auxFetch";

type Init = { method?: string; headers?: Record<string, string>; body?: BodyInit; signal?: AbortSignal };
type Options = { beforeDispatch?: () => void };

function deferred<T = void>() {
    let resolve!: (value: T) => void;
    let reject!: (reason: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

/** Lets every pending microtask and a macrotask run. */
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** The last `authFetch` call: its path, init, and options. */
const sent = () => {
    const call = deps.authFetch.mock.calls.at(-1) as [string, Init, Options] | undefined;
    return call ? { path: call[0], init: call[1], options: call[2] } : null;
};
const upstreamHeaders = (init: Init) =>
    JSON.parse(decodeURIComponent(init.headers!["risu-header"])) as Record<string, string>;

/** A plain `authFetch` stand-in: runs the dispatch check, then answers. */
function answering(response: () => Response) {
    deps.authFetch.mockImplementation(async (_path: string, _init: Init, options: Options = {}) => {
        options.beforeDispatch?.();
        return response();
    });
}

beforeEach(() => {
    deps.awaitSecretWrites.mockResolvedValue(undefined);
    deps.flushResources.mockResolvedValue({ discarded: [], refused: [] });
    deps.assertSaveAdmission.mockImplementation(() => {});
    deps.interceptors.length = 0;
    answering(() => Response.json({ data: [{ id: "m" }] }, { headers: { "x-upstream": "aux" } }));
});

afterEach(() => {
    setEpochMismatchListener(null);
    setResourceEpoch("");
    vi.clearAllMocks();
});

describe("auxFetch", () => {
    it("sends the loaded epoch and routes a marked EpochMismatch through the restore listener before rejecting", async () => {
        setResourceEpoch("loaded-tab-epoch");
        const haltAndReload = vi.fn();
        setEpochMismatchListener(haltAndReload);
        answering(() =>
            Response.json(
                { error: "EpochMismatch", epoch: "restored-epoch" },
                {
                    status: 412,
                    headers: { "risu-aux-refusal": "epoch" },
                },
            ),
        );

        await expect(
            auxFetch("openai-models", "https://api.openai.com/v1/models", { method: "GET" }),
        ).rejects.toMatchObject({
            name: "ResourceEpochMismatchError",
            epoch: "restored-epoch",
        });
        expect(sent()!.init.headers!["x-resource-epoch"]).toBe("loaded-tab-epoch");
        expect(upstreamHeaders(sent()!.init)).not.toHaveProperty("x-resource-epoch");
        expect(haltAndReload).toHaveBeenCalledExactlyOnceWith("restored-epoch");
        expect(getResourceEpoch()).toBe("loaded-tab-epoch");
        expect(deps.authFetch).toHaveBeenCalledOnce();
    });

    it("returns every other epoch-like provider response unconsumed without triggering restore", async () => {
        setResourceEpoch("loaded-tab-epoch");
        const haltAndReload = vi.fn();
        setEpochMismatchListener(haltAndReload);
        for (const [status, marker, body] of [
            [412, null, '{"error":"EpochMismatch","epoch":"provider-epoch"}'],
            [412, "provider", '{"error":"EpochMismatch","epoch":"provider-epoch"}'],
            [412, "epoch", '{"error":"ProviderPrecondition"}'],
            [412, "epoch", "provider error, not JSON"],
            [200, "epoch", '{"error":"EpochMismatch","epoch":"provider-epoch"}'],
        ] as const) {
            answering(
                () => new Response(body, { status, headers: marker === null ? {} : { "risu-aux-refusal": marker } }),
            );
            const response = await auxFetch("openai-models", "https://api.openai.com/v1/models", { method: "GET" });
            expect(response.status).toBe(status);
            expect(response.bodyUsed).toBe(false);
            expect(await response.text()).toBe(body);
        }
        expect(haltAndReload).not.toHaveBeenCalled();
        expect(getResourceEpoch()).toBe("loaded-tab-epoch");
    });

    it("waits for the queued credential writes, then sends the operation's method with the caller's headers and no credential, and logs it", async () => {
        const barrier = deferred();
        deps.awaitSecretWrites.mockReturnValue(barrier.promise);
        const call = auxFetch("anthropic-models", "https://api.anthropic.com/v1/models?x=1", {
            method: "GET",
            headers: { "anthropic-version": "2023-06-01" },
            chatId: "chat-1",
        });
        await settle();
        expect(deps.authFetch).not.toHaveBeenCalled();
        barrier.resolve();
        const response = await call;
        expect(response.status).toBe(200);
        expect(response.headers.get("x-upstream")).toBe("aux");
        const request = sent()!;
        expect(request.path).toBe("/proxy2");
        expect(request.init.method).toBe("GET");
        expect(request.init.body).toBeUndefined();
        expect(request.init.headers!["risu-aux-op"]).toBe("anthropic-models");
        expect(decodeURIComponent(request.init.headers!["risu-url"])).toBe("https://api.anthropic.com/v1/models?x=1");
        expect(upstreamHeaders(request.init)).toEqual({ "anthropic-version": "2023-06-01" });
        expect(request.init.headers).not.toHaveProperty("Content-Type");
        // No key of any name is in what the tab sends; the JWT is `authFetch`'s, in the outer request only.
        expect(JSON.stringify(request.init.headers).toLowerCase()).not.toMatch(/authorization|x-api-key|risu-auth/);
        expect(typeof request.options.beforeDispatch).toBe("function");
        expect(deps.addFetchLog).toHaveBeenCalledTimes(1);
        expect(deps.addFetchLog.mock.calls[0][0]).toEqual({
            body: "",
            headers: { "anthropic-version": "2023-06-01" },
            response: "anthropic-models: 200",
            success: true,
            url: "https://api.anthropic.com/v1/models?x=1",
            resType: "text",
            chatId: "chat-1",
            status: 200,
        });
    });

    it("sends a JSON value as its text with a JSON content type inside, a string or bytes as they are, and the bytes marker outside", async () => {
        await auxFetch("nanogpt-balance", "https://nano-gpt.com/api/check-balance", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: { a: 1 },
        });
        let request = sent()!;
        expect(request.init.method).toBe("POST");
        expect(request.init.body).toBe('{"a":1}');
        expect(upstreamHeaders(request.init)).toEqual({ "Content-Type": "application/json" });
        expect(request.init.headers!["Content-Type"]).toBe("application/octet-stream");
        expect(deps.addFetchLog.mock.calls.at(-1)![0]).toMatchObject({ body: '{"a":1}' });

        await auxFetch("openai-completions", "https://api.openai.com/v1/completions", { body: { prompt: "p" } });
        request = sent()!;
        // The method defaults to POST; a JSON body gets its content type when the caller set none.
        expect(request.init.method).toBe("POST");
        expect(upstreamHeaders(request.init)).toEqual({ "Content-Type": "application/json" });

        const bytes = new Uint8Array([1, 2, 3]);
        await auxFetch("openai-whisper", "https://api.openai.com/v1/audio/transcriptions", {
            headers: { "Content-Type": "audio/wav" },
            body: bytes,
        });
        request = sent()!;
        expect(request.init.body).toBe(bytes);
        expect(upstreamHeaders(request.init)).toEqual({ "Content-Type": "audio/wav" });
        expect(deps.addFetchLog.mock.calls.at(-1)![0]).toMatchObject({ body: "(openai-whisper body)" });
    });

    it("serializes a FormData body once, with the boundary that names its parts", async () => {
        const form = new FormData();
        form.append("model", "whisper-1");
        form.append("file", new Blob([new Uint8Array([1, 2, 3])], { type: "audio/wav" }), "a.wav");
        await auxFetch("openai-whisper", "https://api.openai.com/v1/audio/transcriptions", { body: form });
        const request = sent()!;
        const contentType = upstreamHeaders(request.init)["Content-Type"];
        expect(contentType).toMatch(/^multipart\/form-data; boundary=/);
        const boundary = contentType.slice("multipart/form-data; boundary=".length);
        expect(request.init.body).toBeInstanceOf(Uint8Array);
        const text = new TextDecoder().decode(request.init.body as Uint8Array);
        expect(text).toContain(`--${boundary}\r\n`);
        expect(text).toContain(`--${boundary}--`);
        expect(text).toContain('name="model"');
        expect(text).toContain("whisper-1");
        // (happy-dom names a Blob part `blob`; the browser uses the given file name.)
        expect(text).toMatch(/name="file"; filename="/);
        expect(text).toContain("Content-Type: audio/wav");
        expect(request.init.headers!["Content-Type"]).toBe("application/octet-stream");
    });

    it("runs the body interceptors of its name in order, each over the previous result, and only when a name is given", async () => {
        const seen: [unknown, string][] = [];
        deps.interceptors.push(
            {
                id: "a",
                callback: async (body, type) => {
                    seen.push([body, type]);
                    return { ...body, a: 1 };
                },
            },
            {
                id: "b",
                callback: async (body, type) => {
                    seen.push([body, type]);
                    return undefined;
                },
            },
        );
        await auxFetch("ollama-cloud-tags", "https://ollama.com/api/tags", {
            method: "GET",
            interceptor: "ollama_models",
        });
        expect(seen).toEqual([
            [undefined, "ollama_models"],
            [{ a: 1 }, "ollama_models"],
        ]);
        expect(sent()!.init.body).toBeUndefined();
        seen.length = 0;
        await auxFetch("openai-dalle", "https://api.openai.com/v1/images/generations", {
            body: { prompt: "x" },
            interceptor: "dalle",
        });
        expect(seen).toEqual([
            [{ prompt: "x" }, "dalle"],
            [{ prompt: "x", a: 1 }, "dalle"],
        ]);
        // A hook's return replaces the body; a hook returning nothing keeps it.
        expect(sent()!.init.body).toBe('{"prompt":"x","a":1}');
        seen.length = 0;
        await auxFetch("openai-dalle", "https://api.openai.com/v1/images/generations", { body: { prompt: "y" } });
        expect(seen).toEqual([]);
        expect(sent()!.init.body).toBe('{"prompt":"y"}');
    });

    it("fails before anything is sent when a queued credential write failed, and when saving is halted", async () => {
        deps.awaitSecretWrites.mockRejectedValue(new Error("The server refused a key"));
        await expect(auxFetch("openai-models", "https://api.openai.com/v1/models", { method: "GET" })).rejects.toThrow(
            "The server refused a key",
        );
        expect(deps.authFetch).not.toHaveBeenCalled();
        expect(deps.addFetchLog).not.toHaveBeenCalled();
        deps.awaitSecretWrites.mockResolvedValue(undefined);
        deps.assertSaveAdmission.mockImplementation(() => {
            throw new Error("Saving stopped: the server data was restored");
        });
        await expect(auxFetch("openai-models", "https://api.openai.com/v1/models", { method: "GET" })).rejects.toThrow(
            "Saving stopped",
        );
        expect(deps.authFetch).not.toHaveBeenCalled();
    });

    it("settles at once on an abort while the save barrier waits, and sends nothing when the barrier ends", async () => {
        const barrier = deferred();
        deps.awaitSecretWrites.mockReturnValue(barrier.promise);
        const controller = new AbortController();
        const call = auxFetch("openai-models", "https://api.openai.com/v1/models", {
            method: "GET",
            signal: controller.signal,
        });
        await settle();
        controller.abort();
        await expect(call).rejects.toMatchObject({ name: "AbortError" });
        barrier.resolve();
        await settle();
        expect(deps.authFetch).not.toHaveBeenCalled();
        // An already-aborted signal: nothing starts at all.
        const aborted = new AbortController();
        aborted.abort();
        deps.awaitSecretWrites.mockClear();
        await expect(
            auxFetch("openai-models", "https://api.openai.com/v1/models", { method: "GET", signal: aborted.signal }),
        ).rejects.toMatchObject({ name: "AbortError" });
        expect(deps.awaitSecretWrites).not.toHaveBeenCalled();
        expect(deps.authFetch).not.toHaveBeenCalled();
    });

    it("settles at once on an abort during an interceptor, starts no later interceptor, and sends nothing", async () => {
        const hook = deferred<unknown>();
        const second = vi.fn(async (body: unknown) => body);
        deps.interceptors.push({ id: "slow", callback: () => hook.promise }, { id: "second", callback: second });
        const controller = new AbortController();
        const call = auxFetch("openai-dalle", "https://api.openai.com/v1/images/generations", {
            body: { prompt: "x" },
            interceptor: "dalle",
            signal: controller.signal,
        });
        await settle();
        controller.abort();
        await expect(call).rejects.toMatchObject({ name: "AbortError" });
        hook.resolve({ prompt: "late" });
        await settle();
        expect(second).not.toHaveBeenCalled();
        expect(deps.authFetch).not.toHaveBeenCalled();
    });

    it("leaves no rejection unobserved when a hook aborts synchronously and returns a rejected promise, or rejects after the abort", async () => {
        const unhandled: unknown[] = [];
        const onUnhandled = (reason: unknown) => {
            unhandled.push(reason);
        };
        process.on("unhandledRejection", onUnhandled);
        try {
            const controller = new AbortController();
            const second = vi.fn(async (body: unknown) => body);
            deps.interceptors.push(
                {
                    id: "sync-abort",
                    callback: () => {
                        controller.abort();
                        return Promise.reject(new Error("hook-rejection-sentinel"));
                    },
                },
                { id: "second", callback: second },
            );
            await expect(
                auxFetch("openai-dalle", "https://api.openai.com/v1/images/generations", {
                    body: { prompt: "x" },
                    interceptor: "dalle",
                    signal: controller.signal,
                }),
            ).rejects.toMatchObject({ name: "AbortError" });
            await settle();
            expect(second).not.toHaveBeenCalled();
            expect(deps.authFetch).not.toHaveBeenCalled();

            deps.interceptors.length = 0;
            const late = deferred<unknown>();
            const other = new AbortController();
            deps.interceptors.push({ id: "late", callback: () => late.promise });
            const call = auxFetch("openai-dalle", "https://api.openai.com/v1/images/generations", {
                body: { prompt: "x" },
                interceptor: "dalle",
                signal: other.signal,
            });
            await settle();
            other.abort();
            await expect(call).rejects.toMatchObject({ name: "AbortError" });
            late.reject(new Error("late-rejection-sentinel"));
            await settle();
            await settle();
            expect(unhandled).toEqual([]);
            expect(deps.authFetch).not.toHaveBeenCalled();
        } finally {
            process.off("unhandledRejection", onUnhandled);
        }
    });

    it("checks abort and save admission again right before the request goes out, after authentication, and settles at once on an abort meanwhile", async () => {
        // `authFetch` authenticates and signs (here: waits), then runs the dispatch check, then sends.
        const auth = deferred();
        let dispatched = 0;
        deps.authFetch.mockImplementation(async (_path: string, _init: Init, options: Options = {}) => {
            await auth.promise;
            options.beforeDispatch?.();
            dispatched += 1;
            return Response.json({ ok: true });
        });
        // A restore halts saving while the authentication waits: nothing goes out.
        const halted = auxFetch("openai-models", "https://api.openai.com/v1/models", { method: "GET" });
        await settle();
        expect(deps.authFetch).toHaveBeenCalledTimes(1);
        deps.assertSaveAdmission.mockImplementation(() => {
            throw new Error("Saving stopped: the server data was restored");
        });
        auth.resolve();
        await expect(halted).rejects.toThrow("Saving stopped");
        expect(dispatched).toBe(0);
        expect(deps.addFetchLog).not.toHaveBeenCalled();

        // An abort while the authentication waits settles the call now and fences the dispatch later.
        deps.assertSaveAdmission.mockImplementation(() => {});
        const auth2 = deferred();
        deps.authFetch.mockImplementation(async (_path: string, _init: Init, options: Options = {}) => {
            await auth2.promise;
            options.beforeDispatch?.();
            dispatched += 1;
            return Response.json({ ok: true });
        });
        const controller = new AbortController();
        const aborted = auxFetch("openai-models", "https://api.openai.com/v1/models", {
            method: "GET",
            signal: controller.signal,
        });
        await settle();
        controller.abort();
        await expect(aborted).rejects.toMatchObject({ name: "AbortError" });
        auth2.resolve();
        await settle();
        expect(dispatched).toBe(0);
        // The signal also travels with the request itself.
        expect(sent()!.init.signal).toBe(controller.signal);
    });

    it("auxFetchJson rejects with the signal reason when aborted during dispatch", async () => {
        const dispatched = deferred();
        const response = deferred<Response>();
        deps.authFetch.mockImplementation(() => {
            dispatched.resolve();
            return response.promise;
        });
        const controller = new AbortController();
        const reason = new Error("dispatch aborted");
        const call = auxFetchJson("openai-models", "https://api.openai.com/v1/models", {
            method: "GET",
            signal: controller.signal,
        });
        const rejected = expect(call).rejects.toBe(reason);
        await dispatched.promise;
        controller.abort(reason);
        await rejected;
        response.resolve(Response.json({ data: [] }));
    });

    it("auxFetchJson rejects with the signal reason when the body resolves after an abort", async () => {
        const reading = deferred();
        const body = deferred<string>();
        const response = Response.json({ data: [] });
        vi.spyOn(response, "text").mockImplementation(() => {
            reading.resolve();
            return body.promise;
        });
        answering(() => response);
        const controller = new AbortController();
        const reason = new Error("body read aborted");
        const call = auxFetchJson("openai-models", "https://api.openai.com/v1/models", {
            method: "GET",
            signal: controller.signal,
        });
        const rejected = expect(call).rejects.toBe(reason);
        await reading.promise;
        controller.abort(reason);
        body.resolve('{"data":[]}');
        await rejected;
    });

    it("auxFetchJson answers like globalFetch: parsed JSON, text otherwise, and a failed call as ok: false with its message", async () => {
        expect(await auxFetchJson("openai-models", "https://api.openai.com/v1/models", { method: "GET" })).toEqual({
            ok: true,
            data: { data: [{ id: "m" }] },
            status: 200,
        });
        answering(() => new Response("plain text", { status: 502 }));
        expect(await auxFetchJson("openai-models", "https://api.openai.com/v1/models", { method: "GET" })).toEqual({
            ok: false,
            data: "plain text",
            status: 502,
        });
        answering(() => Response.json({ error: "refused" }, { status: 502 }));
        expect(await auxFetchJson("openai-models", "https://api.openai.com/v1/models", { method: "GET" })).toEqual({
            ok: false,
            data: { error: "refused" },
            status: 502,
        });
        deps.awaitSecretWrites.mockRejectedValue(new Error("A key could not be saved"));
        expect(await auxFetchJson("openai-models", "https://api.openai.com/v1/models", { method: "GET" })).toEqual({
            ok: false,
            data: "Error: A key could not be saved",
            status: 400,
        });
    });
});

describe("auxFetch profile binding", () => {
    it("flushes profiles and keys before secret writes and sends the profile only in the outer header", async () => {
        const resources = deferred<Awaited<ReturnType<typeof deps.flushResources>>>();
        const secrets = deferred();
        deps.flushResources.mockReturnValue(resources.promise);
        deps.awaitSecretWrites.mockReturnValue(secrets.promise);
        const call = auxFetch("nanogpt-models", "https://nano-gpt.com/api/personalized/v1/models", {
            method: "GET",
            profileId: "edited-profile",
        });
        await settle();
        expect(deps.flushResources).toHaveBeenCalledTimes(1);
        expect(deps.awaitSecretWrites).not.toHaveBeenCalled();
        expect(deps.authFetch).not.toHaveBeenCalled();
        resources.resolve({ discarded: [], refused: [] });
        await settle();
        expect(deps.awaitSecretWrites).toHaveBeenCalledTimes(1);
        expect(deps.authFetch).not.toHaveBeenCalled();
        secrets.resolve();
        await call;
        expect(sent()!.init.headers!["risu-aux-profile"]).toBe("edited-profile");
        expect(upstreamHeaders(sent()!.init)).not.toHaveProperty("risu-aux-profile");
    });
    it("refuses a failed resource flush before sending a profile request", async () => {
        deps.flushResources.mockRejectedValue(new Error("Profile could not be saved"));
        await expect(
            auxFetch("nanogpt-models", "https://nano-gpt.com/api/personalized/v1/models", {
                method: "GET",
                profileId: "edited-profile",
            }),
        ).rejects.toThrow("Profile could not be saved");
        expect(deps.awaitSecretWrites).not.toHaveBeenCalled();
        expect(deps.authFetch).not.toHaveBeenCalled();
    });
    it("rejects a profile request at the save deadline and never sends it after a late response", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        const resources = deferred<Awaited<ReturnType<typeof deps.flushResources>>>();
        deps.flushResources.mockReturnValue(resources.promise);
        const fulfilled = vi.fn();
        const rejected = vi.fn();
        const call = auxFetch("openrouter-models", "https://openrouter.ai/api/v1/models", {
            method: "GET",
            profileId: "edited-profile",
        }).then(fulfilled, rejected);
        try {
            await vi.advanceTimersByTimeAsync(29_999);
            expect(deps.flushResources).toHaveBeenCalledOnce();
            expect(fulfilled).not.toHaveBeenCalled();
            expect(rejected).not.toHaveBeenCalled();

            await vi.advanceTimersByTimeAsync(1);
            expect(rejected).toHaveBeenCalledExactlyOnceWith(
                expect.objectContaining({
                    message: languageEnglish.resourceSaveTimedOut,
                }),
            );
        } finally {
            resources.resolve({ discarded: [], refused: [] });
            vi.useRealTimers();
            await call;
        }
        expect(fulfilled).not.toHaveBeenCalled();
        expect(deps.awaitSecretWrites).not.toHaveBeenCalled();
        expect(deps.authFetch).not.toHaveBeenCalled();
    });
    it("keeps a call without a profile independent of resource writes", async () => {
        deps.flushResources.mockImplementation(() => {
            throw new Error("must not flush");
        });
        await auxFetch("openai-models", "https://api.openai.com/v1/models", { method: "GET" });
        expect(deps.flushResources).not.toHaveBeenCalled();
        expect(deps.awaitSecretWrites).toHaveBeenCalledTimes(1);
        expect(sent()!.init.headers).not.toHaveProperty("risu-aux-profile");
    });
});

// These operations read keys or targets from auxiliary settings, even with no profile or
// queued llmSecrets write. Keep this list independent of the implementation's private set.
const settingsOperations = [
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
] as const;

describe("auxFetch auxiliary settings", () => {
    it("waits for newly edited settings to flush even when no credential write is queued", async () => {
        vi.useFakeTimers();
        const wait = vi.spyOn(resourceFlushWait, "waitForResourceFlush");
        const resources = deferred<Awaited<ReturnType<typeof deps.flushResources>>>();
        deps.flushResources.mockReturnValue(resources.promise);
        const controller = new AbortController();
        const calls = settingsOperations.map((op) =>
            auxFetch(op, "https://provider.test/edited-target", {
                signal: controller.signal,
            }),
        );
        try {
            // Drain continuations deterministically without advancing the save deadline.
            await vi.advanceTimersByTimeAsync(0);
            expect(deps.flushResources).toHaveBeenCalledTimes(settingsOperations.length);
            expect(wait).toHaveBeenCalledTimes(settingsOperations.length);
            expect(wait).toHaveBeenCalledWith(resources.promise, controller.signal);
            expect(deps.awaitSecretWrites).not.toHaveBeenCalled();
            expect(deps.authFetch).not.toHaveBeenCalled();
            resources.resolve({ discarded: [], refused: [] });
            await Promise.all(calls);
            expect(deps.awaitSecretWrites).toHaveBeenCalledTimes(settingsOperations.length);
            expect(deps.authFetch.mock.calls.map(([, init]) => init.headers["risu-aux-op"])).toEqual(
                settingsOperations,
            );
            expect(
                deps.authFetch.mock.calls.every(
                    ([path, init]) => path === "/proxy2" && init.signal === controller.signal,
                ),
            ).toBe(true);
        } finally {
            resources.resolve({ discarded: [], refused: [] });
            await Promise.allSettled(calls);
            wait.mockRestore();
            vi.useRealTimers();
        }
    });

    it.each(["discarded", "refused"] as const)("sends nothing when secrets/main is %s", async (outcome) => {
        deps.flushResources.mockResolvedValue({ discarded: [], refused: [], [outcome]: ["secrets/main"] });
        for (const op of settingsOperations) {
            await expect(auxFetch(op, "https://provider.test/endpoint")).rejects.toThrow(
                languageEnglish.auxSettingsSaveFailed,
            );
        }
        expect(deps.awaitSecretWrites).not.toHaveBeenCalled();
        expect(deps.authFetch).not.toHaveBeenCalled();
    });

    it.each(["discarded", "refused"] as const)(
        "a %s memoryTranslateMedia/main blocks only novelai-image",
        async (outcome) => {
            deps.flushResources.mockResolvedValue({
                discarded: [],
                refused: [],
                [outcome]: ["memoryTranslateMedia/main"],
            });
            await expect(auxFetch("novelai-image", "https://novelai.test/image")).rejects.toThrow(
                languageEnglish.auxSettingsSaveFailed,
            );
            expect(deps.authFetch).not.toHaveBeenCalled();
            for (const op of settingsOperations.filter((op) => op !== "novelai-image")) {
                await auxFetch(op, "https://provider.test/endpoint");
            }
            expect(deps.authFetch).toHaveBeenCalledTimes(settingsOperations.length - 1);
        },
    );

    it("forwards Stability multipart bytes and their single content type unchanged", async () => {
        const contentType = "multipart/form-data; boundary=stability-test";
        const bytes = new TextEncoder().encode(
            '--stability-test\r\nContent-Disposition: form-data; name="prompt"\r\n\r\na garden\r\n--stability-test--\r\n',
        );
        await auxFetch("stability-image", "https://api.stability.ai/v2beta/stable-image/generate/core", {
            body: bytes,
            headers: { "content-type": contentType, accept: "image/*" },
        });
        expect(sent()!.init.body).toBe(bytes);
        expect(upstreamHeaders(sent()!.init)).toEqual({ "content-type": contentType, accept: "image/*" });
    });
});

describe("auxFetch character speech saves", () => {
    it("waits for the character save and queued keys before sending the encoded character id", async () => {
        vi.useFakeTimers();
        const resources = deferred<Awaited<ReturnType<typeof deps.flushResources>>>();
        const keys = deferred();
        deps.flushResources.mockReturnValue(resources.promise);
        deps.awaitSecretWrites.mockReturnValue(keys.promise);
        const characterId = "화자 日本語 🐈";
        const call = auxFetch("openai-tts-character", "https://tts.test/v1/audio/speech", {
            characterId,
            body: { input: "Hi" },
        });
        try {
            await vi.advanceTimersByTimeAsync(0);
            expect(deps.authFetch).not.toHaveBeenCalled();
            expect(deps.awaitSecretWrites).not.toHaveBeenCalled();
            resources.resolve({ discarded: ["characters/another"], refused: [] });
            await vi.advanceTimersByTimeAsync(0);
            expect(deps.authFetch).not.toHaveBeenCalled();
            keys.resolve();
            await call;
            expect(sent()!.path).toBe("/proxy2");
            expect(sent()!.init.headers!["risu-aux-character"]).toBe(encodeURIComponent(characterId));
            expect(sent()!.init.headers!["risu-aux-op"]).toBe("openai-tts-character");
            expect(upstreamHeaders(sent()!.init)).toEqual({ "Content-Type": "application/json" });
            expect(sent()!.init.body).toBe('{"input":"Hi"}');
        } finally {
            resources.resolve({ discarded: [], refused: [] });
            keys.resolve();
            await Promise.allSettled([call]);
            vi.useRealTimers();
        }
    });

    it.each([
        ["discarded", "characters/화자"],
        ["refused", "characters/화자"],
        ["discarded", "credentials/main"],
        ["refused", "credentials/main"],
    ] as const)("refuses speech after a %s save of %s", async (outcome, key) => {
        deps.flushResources.mockResolvedValue({ discarded: [], refused: [], [outcome]: [key] });
        await expect(
            auxFetch("openai-tts-character", "https://tts.test/v1/audio/speech", { characterId: "화자" }),
        ).rejects.toThrow(languageEnglish.auxSettingsSaveFailed);
        expect(deps.authFetch).not.toHaveBeenCalled();
        expect(deps.awaitSecretWrites).not.toHaveBeenCalled();
    });
});

describe("auxFetch flushed credential failures", () => {
    it("refuses discarded named-key writes for profile, character speech and auxiliary settings calls before dispatch", async () => {
        deps.flushResources.mockResolvedValue({ discarded: ["llmSecrets/credentials/~speech-key/key"], refused: [] });
        for (const [op, init] of [
            ["openai-models", { method: "GET", profileId: "edited-profile" }],
            ["openai-tts-character", { characterId: "speaker" }],
            ["elevenlabs-voices", { method: "GET" }],
        ] as const) {
            await expect(auxFetch(op, "https://provider.test/endpoint", init)).rejects.toThrow(
                languageEnglish.auxSettingsSaveFailed,
            );
        }
        expect(deps.authFetch).not.toHaveBeenCalled();
        expect(deps.addFetchLog).not.toHaveBeenCalled();
    });

    it("still refuses a later queued-key failure after a flush that discarded only unrelated settings", async () => {
        deps.flushResources.mockResolvedValue({ discarded: ["characters/another-speaker"], refused: [] });
        deps.awaitSecretWrites.mockRejectedValue(new Error("The later named-key save was refused"));
        await expect(
            auxFetch("openai-tts-character", "https://provider.test/v1/audio/speech", { characterId: "speaker" }),
        ).rejects.toThrow("The later named-key save was refused");
        expect(deps.authFetch).not.toHaveBeenCalled();
    });
});
