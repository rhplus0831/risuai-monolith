import { Buffer } from "node:buffer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { safeStructuredClone } from "../../polyfill";

// The tab's server authentication (`serverAuth.ts`, the auth half of the removed storage client,
// one module-level state for every caller) against a fake of the server's auth routes: the first
// run sets the password and registers this browser's key with the same digest (so the very next
// request is authorized), a wrong-key browser logs in once, parallel requests share one check, a
// failed check is tried again, and `authFetch` signs every request. The state is the module's, so
// every test boots the module afresh (`vi.resetModules()`): what the old per-instance `authChecked`
// flag showed is observed as whether the next call sends `/api/test_auth` again.

const { prompts, alerts, keypairs } = vi.hoisted(() => ({
    prompts: { answers: [] as string[], asked: [] as string[] },
    alerts: { alertError: vi.fn(), waitAlert: vi.fn(async () => undefined) },
    keypairs: new Map<string, CryptoKeyPair>(),
}));

vi.mock("../../alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({
        alertInput: vi.fn(async (message: string) => {
            prompts.asked.push(message);
            return prompts.answers.shift() ?? "";
        }),
        alertError: alerts.alertError,
        waitAlert: alerts.waitAlert,
    }),
);
vi.mock("../../util/keypair", () => ({
    base64url: vi.fn((bytes: Uint8Array) => Buffer.from(bytes).toString("base64url")),
    getKeypairStore: vi.fn(async (name: string) => keypairs.get(name) ?? null),
    saveKeypairStore: async (name: string, pair: CryptoKeyPair) => {
        keypairs.set(name, pair);
    },
}));

type ServerAuth = typeof import("../serverAuth");
let auth$: ServerAuth;
let lang$: typeof import("src/lang");

type FakeAuth = {
    password: string | null;
    registered: Set<string>;
    calls: { path: string; body?: any; auth?: string | null }[];
    loginStatus: number;
    setPasswordFailure: { status: number; message: string; plainText?: boolean } | null;
    testAuthStatus: number;
};

function jwtPublicKeyThumb(token: string): string {
    const payload = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf-8"));
    return `${payload.pub.x}.${payload.pub.y}`;
}

function jwtTimes(token: string) {
    const { iat, exp } = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf-8"));
    return [iat, exp];
}

let auth: FakeAuth;

beforeEach(async () => {
    vi.resetModules();
    vi.stubGlobal("safeStructuredClone", safeStructuredClone);
    lang$ = await import("src/lang");
    await lang$.changeLanguage("en");
    auth$ = await import("../serverAuth");
    auth = {
        password: null,
        registered: new Set(),
        calls: [],
        loginStatus: 200,
        setPasswordFailure: null,
        testAuthStatus: 200,
    };
    prompts.answers = [];
    prompts.asked = [];
    vi.stubGlobal(
        "fetch",
        vi.fn(async (path: string, init: RequestInit = {}) => {
            const headers = new Headers(init.headers);
            const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
            const token = headers.get("risu-auth");
            auth.calls.push({ path, body, auth: token });
            switch (path) {
                case "/api/crypto":
                    return new Response(`digest(${body.data})`);
                case "/api/test_auth":
                    if (auth.testAuthStatus !== 200) {
                        return Response.json({ error: "Auth check throttled" }, { status: auth.testAuthStatus });
                    }
                    if (auth.password === null) {
                        return Response.json({ status: "unset" });
                    }
                    return Response.json({
                        status: token && auth.registered.has(jwtPublicKeyThumb(token)) ? "success" : "incorrect",
                    });
                case "/api/set_password":
                    if (auth.setPasswordFailure) {
                        const { status, message, plainText } = auth.setPasswordFailure;
                        return plainText
                            ? new Response(message, { status })
                            : Response.json({ error: message }, { status });
                    }
                    auth.password = body.password;
                    return Response.json({ success: true });
                case "/api/login":
                    if (auth.loginStatus !== 200) {
                        return Response.json({ error: "Wrong password" }, { status: auth.loginStatus });
                    }
                    if (body.password !== auth.password) {
                        return Response.json({ error: "Wrong password" }, { status: 401 });
                    }
                    auth.registered.add(`${body.publicKey.x}.${body.publicKey.y}`);
                    return Response.json({ success: true });
                case "/api/ping":
                    return Response.json({ ok: token !== null && auth.registered.has(jwtPublicKeyThumb(token)) });
                default:
                    return Response.json({ error: `unexpected ${path}` }, { status: 500 });
            }
        }),
    );
});

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
});

const paths = () => auth.calls.map((call) => call.path);

function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((finish) => {
        resolve = finish;
    });
    return { promise, resolve };
}

function observeAuthWaiters() {
    const settled = vi.fn();
    void Promise.allSettled([auth$.ensureAuth(), auth$.authFetch("/api/ping")]).then(settled);
    return settled;
}

/** Whether the module holds the check as done: a checked module sends no `/api/test_auth` for the next call. */
async function checkedState(): Promise<boolean> {
    const before = paths().filter((path) => path === "/api/test_auth").length;
    await auth$.ensureAuth();
    return paths().filter((path) => path === "/api/test_auth").length === before;
}

describe("first run", () => {
    it("uses the setup response clock for the first request after registration", async () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        const serverNow = Date.UTC(2026, 1, 2, 3, 4, 5);
        vi.setSystemTime(serverNow - 600_000);
        const headers = { Date: new Date(serverNow).toUTCString() };
        vi.mocked(fetch).mockResolvedValueOnce(Response.json({ status: "unset" }, { headers }));
        prompts.answers = ["pw"];
        await auth$.authFetch("/api/ping");
        expect(prompts.asked).toEqual([lang$.language.setNodePassword]);
        expect(jwtTimes(auth.calls.at(-1)!.auth!)).toEqual([serverNow / 1000, serverNow / 1000 + 300]);
    });

    it("checks the server during app import and waits for mount before showing a prompt", async () => {
        const mounted = deferred<void>();
        const waiting = deferred<void>();
        prompts.answers = ["pw"];
        const check = auth$.ensureAuth(() => {
            waiting.resolve();
            return mounted.promise;
        });
        await Promise.race([waiting.promise, check]);
        expect(paths()).toEqual(["/api/test_auth"]);
        expect(prompts.asked).toEqual([]);
        mounted.resolve();
        await check;
        expect(prompts.asked).toEqual([lang$.language.setNodePassword]);
    });

    it("requests a secret input for the server password setup prompt", async () => {
        prompts.answers = ["pw"];
        await auth$.ensureAuth();
        const { alertInput } = await import("../../alert");
        expect(alertInput).toHaveBeenCalledExactlyOnceWith(lang$.language.setNodePassword, undefined, undefined, {
            secret: true,
        });
    });

    it("sets the password once and logs this browser in with the same digest, so the next request is authorized", async () => {
        prompts.answers = ["hunter2"];
        await auth$.ensureAuth();
        expect(prompts.asked).toEqual([lang$.language.setNodePassword]);
        expect(paths()).toEqual(["/api/test_auth", "/api/crypto", "/api/set_password", "/api/login"]);
        expect(auth.password).toBe("digest(hunter2)");
        expect(auth.calls[3].body.password).toBe("digest(hunter2)");
        expect(auth.registered.size).toBe(1);
        expect(await checkedState()).toBe(true);
        expect(alerts.alertError).not.toHaveBeenCalled();
        // A later call needs no check and the signed token is accepted.
        const before = auth.calls.length;
        const token = await auth$.getNodeServerProxyAuth();
        expect(auth.calls.length).toBe(before);
        expect(auth.registered.has(jwtPublicKeyThumb(token))).toBe(true);
    });

    it.each([
        { format: "JSON", status: 503, message: "The operator must repair the password file", plainText: false },
        { format: "JSON 400", status: 400, message: "already set", plainText: false },
        { format: "plain text 500", status: 500, message: "already set", plainText: true },
    ])("reports a rejected password setup in $format, skips login, and retries the check", async (failure) => {
        auth.setPasswordFailure = failure;
        prompts.answers = ["pw"];
        await auth$.ensureAuth().catch(() => {});
        expect(alerts.alertError).toHaveBeenCalledWith(failure.message);
        expect(paths()).not.toContain("/api/login");

        auth.setPasswordFailure = null;
        prompts.answers = ["pw"];
        const response = await auth$.authFetch("/api/ping");
        expect(paths().filter((path) => path === "/api/test_auth")).toHaveLength(2);
        expect(paths().filter((path) => path === "/api/login")).toHaveLength(1);
        expect(await response.json()).toEqual({ ok: true });
    });

    it("falls back to existing password login when /api/set_password returns HTTP 400 plain-text 'already set'", async () => {
        const originalFetch = vi.mocked(fetch).getMockImplementation()!;
        vi.mocked(fetch).mockImplementation(async (path, init) => {
            if (path === "/api/set_password") {
                auth.calls.push({ path: String(path) });
                auth.password = "digest(existing)";
                return new Response("already set", { status: 400 });
            }
            return originalFetch(path, init);
        });
        prompts.answers = ["first-tab-draft", "existing"];
        const response = await auth$.authFetch("/api/ping");
        const { alertInput } = await import("../../alert");
        expect(alerts.alertError).not.toHaveBeenCalled();
        expect(prompts.asked).toEqual([lang$.language.setNodePassword, lang$.language.inputNodePassword]);
        expect(vi.mocked(alertInput).mock.calls).toEqual([
            [lang$.language.setNodePassword, undefined, undefined, { secret: true }],
            [lang$.language.inputNodePassword, undefined, undefined, { secret: true }],
        ]);
        expect(paths()).toEqual([
            "/api/test_auth",
            "/api/crypto",
            "/api/set_password",
            "/api/crypto",
            "/api/login",
            "/api/ping",
        ]);
        expect(auth.calls.find((call) => call.path === "/api/login")?.body.password).toBe("digest(existing)");
        expect(await response.json()).toEqual({ ok: true });
        expect(await checkedState()).toBe(true);
    });

    it("rejects empty or cancelled initial password setup before hashing and allows a subsequent retry", async () => {
        prompts.answers = [""];
        const settled = await Promise.allSettled([auth$.ensureAuth(), auth$.authFetch("/api/ping")]);
        expect(settled).toEqual([
            { status: "rejected", reason: lang$.language.serverAuth.passwordSetupCancelled },
            { status: "rejected", reason: lang$.language.serverAuth.passwordSetupCancelled },
        ]);
        expect(paths()).toEqual(["/api/test_auth"]);
        expect(auth.password).toBeNull();
        expect(alerts.alertError).not.toHaveBeenCalled();

        prompts.answers = ["pw"];
        const response = await auth$.authFetch("/api/ping");
        expect(await response.json()).toEqual({ ok: true });
        expect(paths()).toEqual([
            "/api/test_auth",
            "/api/test_auth",
            "/api/crypto",
            "/api/set_password",
            "/api/login",
            "/api/ping",
        ]);
        expect(auth.password).toBe("digest(pw)");
        expect(await checkedState()).toBe(true);
    });

    it("hashes non-empty initial password bytes verbatim without trimming", async () => {
        prompts.answers = [" pw "];
        await auth$.ensureAuth();
        expect(auth.password).toBe("digest( pw )");
    });
});

describe("existing server", () => {
    it("checks a known browser again on server time before prompting a slow device", async () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        const serverNow = Date.UTC(2026, 1, 2, 3, 4, 5);
        vi.setSystemTime(serverNow - 600_000);
        const headers = { Date: new Date(serverNow).toUTCString() };
        vi.mocked(fetch)
            .mockResolvedValueOnce(Response.json({ status: "incorrect" }, { headers }))
            .mockResolvedValueOnce(Response.json({ status: "success" }, { headers }));

        await Promise.all([auth$.ensureAuth(), auth$.ensureAuth()]);
        expect(prompts.asked).toEqual([]);
        expect(vi.mocked(fetch).mock.calls.map(([path]) => path)).toEqual(["/api/test_auth", "/api/test_auth"]);
        const check = new Headers(vi.mocked(fetch).mock.calls[1][1].headers).get("risu-auth")!;
        expect(jwtTimes(check)).toEqual([serverNow / 1000, serverNow / 1000 + 300]);

        vi.setSystemTime(serverNow - 570_000);
        await auth$.authFetch("/api/ping");
        const expected = [serverNow / 1000 + 30, serverNow / 1000 + 330];
        expect(jwtTimes(auth.calls[0].auth!)).toEqual(expected);
        expect(jwtTimes(await auth$.getNodeServerProxyAuth())).toEqual(expected);
    });

    it("retries authentication after a non-OK auth check instead of caching it as complete", async () => {
        auth.testAuthStatus = 429;
        await auth$.ensureAuth().catch(() => {});

        auth.testAuthStatus = 200;
        auth.password = "digest(pw)";
        prompts.answers = ["pw"];
        const response = await auth$.authFetch("/api/ping");
        expect(paths().filter((path) => path === "/api/test_auth")).toHaveLength(2);
        expect(await response.json()).toEqual({ ok: true });
    });

    it("asks for the password when this browser's key is unknown and logs in once", async () => {
        auth.password = "digest(pw)";
        prompts.answers = ["pw"];
        await auth$.ensureAuth();
        expect(prompts.asked).toEqual([lang$.language.inputNodePassword]);
        expect(paths()).toEqual(["/api/test_auth", "/api/crypto", "/api/login"]);
        expect(await checkedState()).toBe(true);
        // A fresh module state (a new tab: the removed storage client's second instance) checks once more,
        // finds the key known, and asks for nothing.
        vi.resetModules();
        const fresh: ServerAuth = await import("../serverAuth");
        await fresh.ensureAuth();
        expect(prompts.asked).toEqual([lang$.language.inputNodePassword]);
        expect(paths().slice(3)).toEqual(["/api/test_auth"]);
    });

    it("reports a failed login, throws, and stays unchecked", async () => {
        auth.password = "digest(pw)";
        prompts.answers = ["wrong"];
        await expect(auth$.ensureAuth()).rejects.toBe("Wrong password");
        expect(alerts.alertError).toHaveBeenCalledWith("Wrong password");
        expect(alerts.waitAlert).toHaveBeenCalledTimes(1);
        // Unchecked: the next call runs the check (and the prompt) again, and succeeds.
        prompts.answers = ["pw"];
        expect(await checkedState()).toBe(false);
        expect(prompts.asked).toEqual([lang$.language.inputNodePassword, lang$.language.inputNodePassword]);
        expect(paths()).toEqual([
            "/api/test_auth",
            "/api/crypto",
            "/api/login",
            "/api/test_auth",
            "/api/crypto",
            "/api/login",
        ]);
        expect(await checkedState()).toBe(true);
    });

    it("runs one check and one prompt for parallel requests", async () => {
        auth.password = "digest(pw)";
        prompts.answers = ["pw"];
        await Promise.all([auth$.ensureAuth(), auth$.ensureAuth(), auth$.getNodeServerProxyAuth()]);
        expect(prompts.asked).toEqual([lang$.language.inputNodePassword]);
        expect(paths().filter((path) => path === "/api/test_auth")).toHaveLength(1);
        expect(paths().filter((path) => path === "/api/login")).toHaveLength(1);
    });

    it("keeps login compatible with an existing empty-password digest on incorrect status", async () => {
        auth.password = "digest()";
        prompts.answers = [""];
        await auth$.ensureAuth();
        expect(paths()).toEqual(["/api/test_auth", "/api/crypto", "/api/login"]);
        expect(await checkedState()).toBe(true);
    });
});

describe("shared-check deadlines", () => {
    it.each(["response", "body"])(
        "times out a held /api/test_auth %s and keeps the replacement check",
        async (heldStep) => {
            vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
            const entered = deferred<void>();
            const firstResponse = deferred<Response>();
            const firstBody = deferred<string>();
            const success = { status: "success" };
            const replacementEntered = deferred<void>();
            const replacementResponse = deferred<Response>();
            const serverFetch = vi.mocked(fetch).getMockImplementation()!;
            let checks = 0;
            vi.mocked(fetch).mockImplementation(async (path, init) => {
                if (path !== "/api/test_auth") return serverFetch(path, init);
                checks++;
                if (checks === 1) {
                    if (heldStep === "response") {
                        entered.resolve();
                        return firstResponse.promise;
                    }
                    const response = Response.json(success);
                    vi.spyOn(response, "text").mockImplementation(() => {
                        entered.resolve();
                        return firstBody.promise;
                    });
                    return response;
                }
                replacementEntered.resolve();
                return replacementResponse.promise;
            });

            const original = observeAuthWaiters();
            await entered.promise;
            await vi.advanceTimersByTimeAsync(19_999);
            expect(original).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(1);
            expect(original).toHaveBeenCalledExactlyOnceWith([
                { status: "rejected", reason: expect.any(Error) },
                { status: "rejected", reason: expect.any(Error) },
            ]);
            expect(checks).toBe(1);
            expect(paths()).not.toContain("/api/ping");

            const replacement = auth$.ensureAuth();
            const completed = vi.fn();
            void replacement.then(completed, completed);
            // Fail promptly if callers keep joining the expired check.
            await Promise.race([replacementEntered.promise, replacement.catch(() => {})]);
            expect(checks).toBe(2);
            firstResponse.resolve(Response.json(success));
            firstBody.resolve(JSON.stringify(success));
            await vi.advanceTimersByTimeAsync(0);
            const joined = auth$.ensureAuth();
            void joined.then(completed, completed);
            await vi.advanceTimersByTimeAsync(0);
            expect(completed).not.toHaveBeenCalled();

            replacementResponse.resolve(Response.json(success));
            await Promise.all([replacement, joined]);
            await auth$.ensureAuth();
            expect(checks).toBe(2);
        },
    );

    it("times out shared signing and authenticates the next request", async ({ onTestFinished }) => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
        const entered = deferred<void>();
        const sign = vi.spyOn(crypto.subtle, "sign").mockImplementationOnce(() => {
            entered.resolve();
            return new Promise<ArrayBuffer>(() => {});
        });
        onTestFinished(() => {
            sign.mockRestore();
        });
        prompts.answers = ["pw"];

        const original = observeAuthWaiters();
        await entered.promise;
        await vi.advanceTimersByTimeAsync(19_999);
        expect(original).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(original).toHaveBeenCalledExactlyOnceWith([
            { status: "rejected", reason: expect.any(Error) },
            { status: "rejected", reason: expect.any(Error) },
        ]);
        expect(paths()).toEqual([]);

        const response = await auth$.authFetch("/api/ping");
        expect(paths().filter((path) => path === "/api/test_auth")).toHaveLength(1);
        expect(await response.json()).toEqual({ ok: true });
    });

    it("keeps the replacement signing key when the expired generation finishes", async ({ onTestFinished }) => {
        keypairs.delete("node");
        const expiredKey = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
            "sign",
            "verify",
        ]);
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
        const entered = deferred<void>();
        const generated = deferred<CryptoKeyPair>();
        const generateKey = vi.spyOn(crypto.subtle, "generateKey").mockImplementationOnce(() => {
            entered.resolve();
            return generated.promise;
        });
        onTestFinished(() => {
            generateKey.mockRestore();
        });
        prompts.answers = ["pw"];

        const settled = vi.fn();
        void auth$.ensureAuth().then(settled, settled);
        await entered.promise;
        await vi.advanceTimersByTimeAsync(20_000);
        expect(settled).toHaveBeenCalledExactlyOnceWith(expect.any(Error));
        expect(await (await auth$.authFetch("/api/ping")).json()).toEqual({ ok: true });

        generated.resolve(expiredKey);
        await vi.advanceTimersByTimeAsync(0);
        expect(await (await auth$.authFetch("/api/ping")).json()).toEqual({ ok: true });
        expect(paths().filter((path) => path === "/api/test_auth")).toHaveLength(1);
        expect(prompts.asked).toHaveLength(1);
    });
});

describe("localized failures", () => {
    it("uses the selected English or Korean serverAuth message and HTTP status for empty failure bodies", async () => {
        const serverFetch = vi.mocked(fetch).getMockImplementation()!;
        for (const locale of ["en", "ko"]) {
            await lang$.changeLanguage(locale);
            for (const [route, key, status] of [
                ["/api/login", "loginFailed", 401],
                ["/api/set_password", "passwordSetupFailed", 409],
                ["/api/test_auth", "authenticationFailed", 503],
                ["/api/crypto", "passwordCryptoFailed", 422],
            ] as const) {
                auth.password = route === "/api/login" ? "digest(pw)" : null;
                auth.registered.clear();
                prompts.answers = ["pw"];
                alerts.alertError.mockClear();
                vi.mocked(fetch).mockImplementation((input, init) =>
                    input === route ? Promise.resolve(new Response(null, { status })) : serverFetch(input, init),
                );

                const expected = lang$.language.serverAuth[key](status);
                expect(expected).toContain(String(status));
                expect(expected).toMatch(locale === "ko" ? /[가-힣]/ : /[a-z]/i);
                await expect(auth$.ensureAuth(), `${locale} ${key}`).rejects.toBe(expected);
                if (route === "/api/login" || route === "/api/set_password") {
                    expect(alerts.alertError).toHaveBeenCalledExactlyOnceWith(expected);
                }
            }
        }
    });
});

describe("authFetch", () => {
    it("shares the checked signing key across requests and proxy calls but signs each token afresh", async ({
        onTestFinished,
    }) => {
        const { getKeypairStore } = await import("../../util/keypair");
        const exported = vi.spyOn(crypto.subtle, "exportKey");
        const signed = vi.spyOn(crypto.subtle, "sign");
        onTestFinished(() => {
            exported.mockRestore();
            signed.mockRestore();
        });
        prompts.answers = ["pw"];
        const [a, b, proxy] = await Promise.all([
            auth$.authFetch("/api/ping"),
            auth$.authFetch("/api/ping"),
            auth$.getNodeServerProxyAuth(),
        ]);
        const c = await auth$.authFetch("/api/ping");
        for (const response of [a, b, c]) expect(await response.json()).toEqual({ ok: true });
        expect(auth.registered.has(jwtPublicKeyThumb(proxy))).toBe(true);
        // One probe, three requests and one proxy call.
        expect([getKeypairStore, exported, signed].map((fn) => vi.mocked(fn).mock.calls.length)).toEqual([1, 1, 5]);
    });

    it("aborts one caller waiting for shared authentication without dispatching it or cancelling the other caller", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
        let enter!: () => void;
        let release!: () => void;
        const entered = new Promise<void>((resolve) => {
            enter = resolve;
        });
        const held = new Promise<void>((resolve) => {
            release = resolve;
        });
        const serverFetch = vi.mocked(fetch).getMockImplementation()!;
        vi.mocked(fetch).mockImplementation(async (input, init) => {
            if (input === "/api/test_auth") {
                enter();
                await held;
            }
            return serverFetch(input, init);
        });
        prompts.answers = ["pw"];
        const cancelled = new AbortController();
        const surviving = new AbortController();
        const result = { settled: false, error: undefined as unknown };
        const abandoned = auth$.authFetch("/api/ping", { signal: cancelled.signal });
        void abandoned.then(
            () => {
                result.settled = true;
            },
            (error) => {
                result.error = error;
                result.settled = true;
            },
        );
        const other = auth$.authFetch("/api/ping", { signal: surviving.signal });
        await entered;
        cancelled.abort();
        await vi.advanceTimersByTimeAsync(0);
        expect(result.settled).toBe(true);
        expect(result.error).toMatchObject({ name: "AbortError" });
        expect(paths()).not.toContain("/api/ping");
        release();
        expect(await (await other).json()).toEqual({ ok: true });
        expect(paths().filter((path) => path === "/api/test_auth")).toHaveLength(1);
        const requests = vi.mocked(fetch).mock.calls.filter(([path]) => path === "/api/ping");
        expect(requests).toHaveLength(1);
        expect(requests[0][1]?.signal).toBe(surviving.signal);
    });

    it("signs the request with the module's auth state and keeps the caller's headers and options", async () => {
        auth.password = "digest(pw)";
        prompts.answers = ["pw"];
        const response = await auth$.authFetch("/api/ping", {
            method: "POST",
            headers: { "x-custom": "1" },
            cache: "no-store",
        });
        expect(await response.json()).toEqual({ ok: true });
        const ping = auth.calls.find((call) => call.path === "/api/ping")!;
        expect(ping.auth).toBeTruthy();
        const init = (fetch as any).mock.calls.find(([path]: [string]) => path === "/api/ping")[1] as RequestInit;
        expect(new Headers(init.headers).get("x-custom")).toBe("1");
        expect(init.method).toBe("POST");
        expect(init.cache).toBe("no-store");
        expect(prompts.asked).toEqual([lang$.language.inputNodePassword]);
        await auth$.authFetch("/api/ping");
        expect(prompts.asked).toEqual([lang$.language.inputNodePassword]);
    });

    it("runs beforeDispatch after the authentication and the signing, right before the request, and a throw stops it (7b)", async () => {
        // The module state is fresh (`beforeEach`), so the authentication runs inside this test.
        const { authFetch: freshAuthFetch } = auth$;
        auth.password = "digest(pw)";
        prompts.answers = ["pw"];
        const order: string[] = [];
        const response = await freshAuthFetch(
            "/api/ping",
            {},
            {
                beforeDispatch: () => {
                    order.push(`dispatch after ${paths().join(",")}`);
                },
            },
        );
        expect(await response.json()).toEqual({ ok: true });
        // The check ran once the password prompt and the login were done, with no ping sent yet.
        expect(order).toEqual(["dispatch after /api/test_auth,/api/crypto,/api/login"]);
        expect(paths().at(-1)).toBe("/api/ping");
        const before = auth.calls.length;
        await expect(
            freshAuthFetch(
                "/api/ping",
                {},
                {
                    beforeDispatch: () => {
                        throw new Error("Saving stopped: the server data was restored");
                    },
                },
            ),
        ).rejects.toThrow("Saving stopped");
        expect(auth.calls.length).toBe(before);
    });
});

describe("createAuth secure context check", () => {
    it.each([
        ["without a stored key", false],
        ["with a stored key", true],
    ])("explains the HTTPS/localhost requirement when crypto.subtle is unavailable %s", async (_label, hasKey) => {
        if (hasKey) {
            keypairs.set("node", {} as CryptoKeyPair);
        } else {
            keypairs.delete("node");
        }
        vi.stubGlobal("crypto", {});
        await expect(auth$.ensureAuth()).rejects.toThrow(/is not a secure context.*HTTPS.*localhost/s);
        expect(paths()).toEqual([]);
    });

    it("explains the secure context requirement without assuming location exists", async () => {
        vi.stubGlobal("crypto", {});
        vi.stubGlobal("location", undefined);
        await expect(auth$.ensureAuth()).rejects.toThrow(/is not a secure context.*HTTPS.*localhost/s);
    });
});
