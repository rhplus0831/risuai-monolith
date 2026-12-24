// @vitest-environment node
import { generateKeyPairSync } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Withdrawal } from "../data/withdrawals.ts";
import { createClaudeObserver, limitCacheControls, yieldingCacheControl } from "../llm/claudeObserver.ts";
import { collectSecrets, createRedactor, REDACTED, redactHeaderText } from "../llm/redact.ts";
import { createVertexTokenCache } from "../llm/vertexToken.ts";
import { sleep, waitFor } from "./testSupport.ts";

// The request layer's services in isolation: the secret-free projection (`redact.ts`: every stored
// credential in its raw, JSON-escaped, doubly escaped, and URL-encoded forms, however short;
// `carries` for content the tab must get unaltered; the by-name header and query rules), the
// Vertex token cache (`vertexToken.ts`: one refresh per credential shared by its waiters, aborted
// when the last waiter leaves or at `clear`), and the Claude cache warmer (`claudeObserver.ts`:
// one per server, its timer and retries owned by a registration period) with its marker limit.

afterEach(() => {
    vi.useRealTimers();
});

describe("the redactor", () => {
    it("masks a collected Vertex access token in plain text", () => {
        const redactor = createRedactor(collectSecrets({ vertexAccessToken: "DUMMY_VERTEX_VALUE" }));
        expect(redactor.text("The value was DUMMY_VERTEX_VALUE in this message.")).toBe(
            `The value was ${REDACTED} in this message.`,
        );
    });

    const weird = 'se/cret"\\end';

    it("replaces every form of a credential in a text, however short, and masks the named query parameters", () => {
        const redactor = createRedactor([weird, "q7", ""]);
        expect(redactor.text(`raw ${weird} json ${JSON.stringify(weird)} url ${encodeURIComponent(weird)}`)).toBe(
            `raw ${REDACTED} json "${REDACTED}" url ${REDACTED}`,
        );
        expect(redactor.text(JSON.stringify({ nested: JSON.stringify({ key: weird }) }))).not.toContain("se/cret");
        expect(redactor.text("key q7 here")).toBe(`key ${REDACTED} here`);
        expect(redactor.text("https://x.test/v1?key=abc&other=1&token=t#frag")).toBe(
            `https://x.test/v1?key=${REDACTED}&other=1&token=${REDACTED}#frag`,
        );
        // An empty credential is nothing to redact.
        expect(redactor.text("plain")).toBe("plain");
        expect(createRedactor([]).text("plain q7")).toBe("plain q7");
    });

    it("replaces a credential that contains another one whole, and learns a token added later", () => {
        const redactor = createRedactor(["LONG-SECRET", "s"]);
        expect(redactor.text("LONG-SECRET")).toBe(REDACTED);
        redactor.add("vertex-token");
        expect(redactor.text("Bearer vertex-token")).toBe(`Bearer ${REDACTED}`);
    });

    it("projects a value deeply, masking the credential headers by name and leaving other fields alone", () => {
        const redactor = createRedactor(["k1"]);
        expect(
            redactor.apply({
                Authorization: "Bearer other",
                "x-api-key": "",
                model: "gpt",
                nested: [{ "X-Goog-Api-Key": "x", text: "has k1" }],
            }),
        ).toEqual({
            Authorization: REDACTED,
            "x-api-key": "",
            model: "gpt",
            nested: [{ "X-Goog-Api-Key": REDACTED, text: `has ${REDACTED}` }],
        });
    });

    it("`carries` finds a credential in a string, an array, a value, or a property name at any depth, in any form", () => {
        const redactor = createRedactor([weird]);
        const forms = [
            weird,
            JSON.stringify(weird).slice(1, -1),
            JSON.stringify(JSON.stringify(weird)).slice(3, -3),
            encodeURIComponent(weird),
        ];
        for (const form of forms) {
            expect(redactor.carries({ outer: [{ value: `x${form}y` }] })).toBe(true);
            expect(redactor.carries({ outer: [{ [form]: "value" }] })).toBe(true);
            expect(redactor.carries(form)).toBe(true);
        }
        // Repeated use: the global expression's position does not leak between calls.
        expect([1, 2, 3].map(() => (redactor.text(weird), redactor.carries(weird)))).toEqual([true, true, true]);
        expect(redactor.carries({ clean: ["text", 1, null, { a: "b" }] })).toBe(false);
        // The by-name query rule is a text projection, not a credential: a public token is not refused.
        expect(redactor.carries("https://x.test/?token=public-value")).toBe(false);
        expect(createRedactor([]).carries("anything")).toBe(false);
    });

    it("redacts percent escapes in either hex case without refusing a short credential's carried forms", () => {
        const redactor = createRedactor(["Ab+/é"]);
        const forms = ["Ab%2B%2F%C3%A9", "Ab%2b%2f%c3%a9", "Ab%2b%2F%c3%A9"];
        for (const form of forms) {
            expect(redactor.text(`keep%2f ${form} keep%aB`)).toBe(`keep%2f ${REDACTED} keep%aB`);
            expect(redactor.apply({ outer: [{ value: form }] })).toEqual({ outer: [{ value: REDACTED }] });
            expect(redactor.carries({ outer: [{ [form]: "public" }] })).toBe(false);
            expect(redactor.carries({ outer: [{ value: form }] })).toBe(false);
        }
        expect(redactor.text("ab%2b%2f%c3%a9")).toBe("ab%2b%2f%c3%a9");
        expect(redactor.carries({ "ab%2b%2f%c3%a9": "public" })).toBe(false);
    });

    it("trims a bounded trailing encoded credential prefix even halfway through a lowercase hex pair", () => {
        const redactor = createRedactor(["Ab+/é"]);
        const captured = "keep%2f Ab%2b%2f%c3%a";
        expect(redactor.trimPartial(redactor.text(captured))).toBe("keep%2f ");
    });

    it("preserves unmatched trailing percent spelling: a partial hex digit is not a literal credential prefix", () => {
        const redactor = createRedactor(["Ab+/é"]);
        expect(redactor.trimPartial("keep%2f ab%2b%2f%c3%a")).toBe("keep%2f ab%2b%2f%c3%a");
    });

    it("learns encoded credentials after construction and matches the longest before its encoded prefix", () => {
        const redactor = createRedactor(["Ab+/"]);
        redactor.add("Ab+/é");
        expect(redactor.text("Ab%2b%2f%c3%a9 Ab%2b%2f")).toBe(`${REDACTED} ${REDACTED}`);
        expect(redactor.carries({ "Ab%2b%2f%c3%a9": "value" })).toBe(false);
    });

    it("collects every named credential's key, its colon-separated parts, and its client email, but not its name or project", () => {
        const secrets = collectSecrets({
            credentials: {
                a: { name: "Work", type: "bedrock", key: "AKIANAMED:named-secret:eu-west-1" },
                b: {
                    name: "SA",
                    type: "vertex",
                    key: "named-pem",
                    clientEmail: "named@sa.test",
                    projectId: "named-project",
                },
            },
        } as never);
        expect(secrets).toEqual(
            expect.arrayContaining([
                "AKIANAMED:named-secret:eu-west-1",
                "AKIANAMED",
                "named-secret",
                "eu-west-1",
                "named-pem",
                "named@sa.test",
            ]),
        );
        expect(secrets).not.toContain("Work");
        expect(secrets).not.toContain("named-project");
        const redactor = createRedactor(secrets);
        expect(redactor.text("upstream said: bad key named-secret for named@sa.test")).toBe(
            `upstream said: bad key ${REDACTED} for ${REDACTED}`,
        );
    });

    it("collects every credential leaf of a request, the Bedrock key's parts, and no readable sibling", () => {
        const secrets = collectSecrets({
            openAIKey: "oai",
            claudeAPIKey: "AKIA:secretpart:us-east-1",
            google: { accessToken: "goog", projectId: "my-project" },
            hordeConfig: { apiKey: "horde", model: "model-name", softPrompt: "sp" },
            novelai: { token: "nai", model: "clio-v1" },
            vertexClientEmail: "me@gserviceaccount.com",
            vertexPrivateKey: "-----BEGIN PRIVATE KEY-----x",
            OaiCompAPIKeys: { deepseek: "ds" },
        } as never);
        expect(secrets).toEqual(
            expect.arrayContaining([
                "oai",
                "AKIA:secretpart:us-east-1",
                "AKIA",
                "secretpart",
                "us-east-1",
                "goog",
                "horde",
                "nai",
                "-----BEGIN PRIVATE KEY-----x",
                "ds",
            ]),
        );
        for (const sibling of ["my-project", "model-name", "sp", "clio-v1", "me@gserviceaccount.com"]) {
            expect(secrets).not.toContain(sibling);
        }
    });

    it("masks the credential headers inside a log entry's header text, by name, case-insensitively", () => {
        const masked = JSON.parse(
            redactHeaderText(
                JSON.stringify({ Authorization: "Bearer x", "X-API-Key": "k", other: "o", "api-key": "" }),
            ),
        );
        expect(masked).toEqual({ Authorization: REDACTED, "X-API-Key": REDACTED, other: "o", "api-key": "" });
        expect(redactHeaderText("not json")).toBe("not json");
        expect(redactHeaderText("[1]")).toBe("[1]");
    });
});

describe("the Vertex token cache", () => {
    const { privateKey } = generateKeyPairSync("rsa", {
        modulusLength: 2048,
        privateKeyEncoding: { type: "pkcs8", format: "pem" },
        publicKeyEncoding: { type: "spki", format: "pem" },
    });
    const email = "svc@gserviceaccount.com";

    function tokenServer() {
        const calls: { signal: AbortSignal; release: (token: string | null) => void }[] = [];
        const fetchImpl = (async (_url: unknown, init: RequestInit = {}) =>
            await new Promise<Response>((resolve, reject) => {
                const signal = init.signal as AbortSignal;
                signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
                calls.push({
                    signal,
                    release: (token) =>
                        resolve(
                            token === null
                                ? new Response(JSON.stringify({ error: "denied" }), { status: 401 })
                                : Response.json({ access_token: token }),
                        ),
                });
            })) as typeof fetch;
        return { calls, fetchImpl };
    }

    it("shares one refresh among concurrent waiters, caches the token until its expiry, and refreshes after it", async () => {
        let now = 1_000_000;
        const { calls, fetchImpl } = tokenServer();
        const cache = createVertexTokenCache({ fetchImpl, now: () => now });
        const first = cache.get(email, privateKey);
        const second = cache.get(email, privateKey, new AbortController().signal);
        await waitFor(() => calls.length === 1);
        calls[0].release("tok-1");
        expect(await Promise.all([first, second])).toEqual(["tok-1", "tok-1"]);
        expect(await cache.get(email, privateKey)).toBe("tok-1");
        expect(calls).toHaveLength(1);
        now += 3500 * 1000 + 1;
        const refreshed = cache.get(email, privateKey);
        await waitFor(() => calls.length === 2);
        calls[1].release("tok-2");
        expect(await refreshed).toBe("tok-2");
        // Another credential is another refresh.
        const other = cache.get("other@gserviceaccount.com", privateKey);
        await waitFor(() => calls.length === 3);
        calls[2].release("tok-3");
        expect(await other).toBe("tok-3");
    });

    it("keeps a refresh alive while another waiter needs it, and aborts it when the last waiter leaves", async () => {
        const { calls, fetchImpl } = tokenServer();
        const cache = createVertexTokenCache({ fetchImpl });
        const a = new AbortController();
        const b = new AbortController();
        const first = cache.get(email, privateKey, a.signal);
        const second = cache.get(email, privateKey, b.signal);
        await waitFor(() => calls.length === 1);
        a.abort(new Error("first left"));
        await expect(first).rejects.toThrow("first left");
        expect(calls[0].signal.aborted).toBe(false);
        b.abort(new Error("last left"));
        await expect(second).rejects.toThrow("last left");
        await waitFor(() => calls[0].signal.aborted);
        // The next request starts a new refresh instead of joining the abandoned one.
        const third = cache.get(email, privateKey);
        await waitFor(() => calls.length === 2);
        calls[1].release("tok");
        expect(await third).toBe("tok");
    });

    it("rejects a pre-aborted request without a refresh, a failed refresh with its reason, and `clear` aborts every refresh", async () => {
        const unhandled: unknown[] = [];
        const onUnhandled = (reason: unknown) => unhandled.push(reason);
        process.on("unhandledRejection", onUnhandled);
        try {
            const { calls, fetchImpl } = tokenServer();
            const cache = createVertexTokenCache({ fetchImpl });
            const aborted = new AbortController();
            aborted.abort(new Error("gone"));
            await expect(cache.get(email, privateKey, aborted.signal)).rejects.toThrow("gone");
            await expect(cache.get("not-a-service-account", privateKey)).rejects.toThrow(/gserviceaccount/);
            expect(calls).toHaveLength(0);
            const failing = cache.get(email, privateKey);
            await waitFor(() => calls.length === 1);
            calls[0].release(null);
            await expect(failing).rejects.toThrow(/Failed to refresh google access token/);
            const cleared = cache.get(email, privateKey, new AbortController().signal);
            await waitFor(() => calls.length === 2);
            cache.clear();
            expect(calls[1].signal.aborted).toBe(true);
            await expect(cleared).rejects.toThrow();
            await sleep(5);
            expect(unhandled).toEqual([]);
        } finally {
            process.off("unhandledRejection", onUnhandled);
        }
    });
});

describe("the Claude cache warmer", () => {
    type WarmAnswer = { status?: number; body?: string; throwError?: Error };
    function warmer(answers: WarmAnswer[] = [], options: { hold?: boolean } = {}) {
        const calls: {
            url: string;
            body: unknown;
            headers: Record<string, string>;
            signal: AbortSignal;
            release: (answer?: WarmAnswer) => void;
        }[] = [];
        let now = 0;
        const fetchImpl = (async (url: string, init: RequestInit = {}) =>
            await new Promise<Response>((resolve, reject) => {
                const release = (answer: WarmAnswer = {}) => {
                    if (answer.throwError) {
                        reject(answer.throwError);
                        return;
                    }
                    const status = answer.status ?? 200;
                    const body =
                        answer.body ??
                        (status >= 200 && status < 300
                            ? JSON.stringify({ usage: { cache_read_input_tokens: 120 } })
                            : "{}");
                    resolve(new Response(body, { status }));
                };
                calls.push({
                    url,
                    body: JSON.parse(init.body as string),
                    headers: init.headers as Record<string, string>,
                    signal: init.signal as AbortSignal,
                    release,
                });
                if (!options.hold) {
                    release(answers.shift() ?? {});
                }
            })) as never;
        const observer = createClaudeObserver({ fetchImpl, now: () => now });
        // The clock and the timers move together, in the warmer's own check interval.
        const advance = async (ms: number) => {
            for (let left = ms; left > 0; left -= 20_000) {
                const step = Math.min(left, 20_000);
                now += step;
                await vi.advanceTimersByTimeAsync(step);
            }
        };
        return { observer, calls, advance };
    }
    const cachedBody = (ttl?: "1h", extra: Record<string, unknown> = {}) => ({
        model: "claude",
        max_tokens: 800,
        stream: true,
        system: [
            {
                type: "text",
                text: "Stable",
                cache_control: ttl ? { type: "ephemeral", ttl } : { type: "ephemeral" },
            },
        ],
        messages: [],
        ...extra,
    });
    const target = {
        url: "https://api.anthropic.com/v1/messages",
        body: cachedBody(),
        headers: { "x-api-key": "k" },
    };

    it("warms cached bodies with max_tokens 10 and stream false on TTL-aware intervals, skipping uncached or thinking requests", async () => {
        vi.useFakeTimers();
        const { observer, calls, advance } = warmer();
        await advance(10 * 60_000);
        expect(calls).toHaveLength(0);

        // Cacheless and thinking-enabled/adaptive bodies are ignored.
        observer.register({ url: target.url, body: { model: "claude", max_tokens: 800, messages: [] }, headers: {} });
        observer.register({
            url: target.url,
            body: cachedBody(undefined, { thinking: { type: "enabled", budget_tokens: 1024 } }),
            headers: {},
        });
        observer.register({
            url: target.url,
            body: cachedBody(undefined, { thinking: { type: "adaptive" } }),
            headers: {},
        });
        await advance(10 * 60_000);
        expect(calls).toHaveLength(0);

        // Standard 5-minute TTL warms after 4.5 minutes, at most five times.
        observer.register(target);
        await advance(4 * 60_000);
        expect(calls).toHaveLength(0);
        await advance(60_000);
        expect(calls).toHaveLength(1);
        // A system-only marker warms the system prefix with a short user continuation.
        expect(calls[0]).toMatchObject({
            url: target.url,
            body: {
                ...target.body,
                max_tokens: 10,
                stream: false,
                messages: [{ role: "user", content: [{ type: "text", text: expect.any(String) }] }],
            },
            headers: { "Content-Type": "application/json", "x-api-key": "k" },
        });
        // The registered body is a copy: the caller's object keeps its max_tokens and stream flag.
        expect(target.body.max_tokens).toBe(800);
        expect(target.body.stream).toBe(true);
        await advance(60 * 60_000);
        expect(calls).toHaveLength(5);

        // Exclusively 1-hour entries warm every 55 minutes; mixed 1h + 5m entries keep the 4.5-minute cadence.
        const oneHour = warmer();
        oneHour.observer.register({ ...target, body: cachedBody("1h") });
        await oneHour.advance(54 * 60_000);
        expect(oneHour.calls).toHaveLength(0);
        await oneHour.advance(2 * 60_000);
        expect(oneHour.calls).toHaveLength(1);
        oneHour.observer.register({
            ...target,
            body: {
                ...cachedBody("1h"),
                messages: [
                    {
                        role: "user",
                        content: [{ type: "text", text: "hi", cache_control: { type: "ephemeral" } }],
                    },
                ],
            },
        });
        await oneHour.advance(5 * 60_000);
        expect(oneHour.calls).toHaveLength(2);

        observer.dispose();
        oneHour.observer.dispose();
    });

    it("warms only the last marked prefix with a short valid continuation and the marker's TTL", async () => {
        vi.useFakeTimers();
        const text = (value: string) => ({ type: "text", text: value });
        for (const boundary of ["tools", "system", "user", "assistant"] as const) {
            const oneHour = boundary === "assistant";
            const marker = { type: "ephemeral", ...(oneHour ? { ttl: "1h" } : {}) };
            const tools = [
                {
                    name: "first",
                    input_schema: { type: "object" },
                    ...(boundary === "tools" ? { cache_control: marker } : {}),
                },
                { name: "second", input_schema: { type: "object" } },
            ];
            const system = [
                { ...text("Stable"), ...(boundary === "system" ? { cache_control: marker } : {}) },
                text("System suffix"),
            ];
            const messages = [
                {
                    role: "user",
                    content: [
                        text("Question"),
                        { ...text("User boundary"), ...(boundary === "user" ? { cache_control: marker } : {}) },
                        text("User suffix"),
                    ],
                },
                {
                    role: "assistant",
                    content: [
                        {
                            ...text("Assistant boundary"),
                            ...(boundary === "assistant" ? { cache_control: marker } : {}),
                        },
                        text("Assistant suffix"),
                    ],
                },
                { role: "user", content: [text("Uncached latest turn")] },
            ];
            const body = { model: "claude", max_tokens: 800, stream: true, tools, system, messages };
            const original = structuredClone(body);
            const { observer, calls, advance } = warmer();
            try {
                observer.register({ ...target, body });
                await advance(oneHour ? 54 * 60_000 : 4 * 60_000);
                expect(calls).toHaveLength(0);
                await advance(2 * 60_000);
                expect(calls).toHaveLength(1);
                const warmed = calls[0].body as any;
                expect(warmed).toMatchObject({ model: "claude", max_tokens: 10, stream: false });
                expect(warmed.tools).toEqual(boundary === "tools" ? tools.slice(0, 1) : tools);
                expect(warmed.system).toEqual(
                    boundary === "tools" ? undefined : boundary === "system" ? system.slice(0, 1) : system,
                );
                const retained =
                    boundary === "user"
                        ? [{ ...messages[0], content: messages[0].content.slice(0, 2) }]
                        : boundary === "assistant"
                          ? [messages[0], { ...messages[1], content: messages[1].content.slice(0, 1) }]
                          : [];
                expect(warmed.messages.slice(0, retained.length)).toEqual(retained);
                expect(warmed.messages).toHaveLength(retained.length + (boundary === "user" ? 0 : 1));
                if (boundary !== "user") {
                    const continuation = warmed.messages.at(-1);
                    expect(continuation.role).toBe("user");
                    expect(continuation.content).toHaveLength(1);
                    expect(continuation.content[0].type).toBe("text");
                    expect(continuation.content[0].text.trim().length).toBeGreaterThan(0);
                    expect(continuation.content[0].text.length).toBeLessThan(40);
                }
                expect(JSON.stringify(warmed)).not.toContain("Uncached latest turn");
                expect(body).toEqual(original);
            } finally {
                observer.dispose();
            }
        }
    });

    it("keeps all paired tool results when warming and falls back to the full request for a marked tool use", async () => {
        vi.useFakeTimers();
        for (const markToolUse of [false, true]) {
            const marker = { cache_control: { type: "ephemeral" } };
            const messages = [
                { role: "user", content: [{ type: "text", text: "Roll twice" }] },
                {
                    role: "assistant",
                    content: [
                        { type: "tool_use", id: "a", name: "rollDice", input: {}, ...(markToolUse ? marker : {}) },
                        { type: "tool_use", id: "b", name: "rollDice", input: {} },
                    ],
                },
                {
                    role: "user",
                    content: [
                        { type: "tool_result", tool_use_id: "a", content: "4", ...(!markToolUse ? marker : {}) },
                        { type: "tool_result", tool_use_id: "b", content: "6" },
                        { type: "text", text: "Uncached suffix" },
                    ],
                },
                { role: "assistant", content: [{ type: "text", text: "The total is ten" }] },
                { role: "user", content: [{ type: "text", text: "Try again" }] },
            ];
            const body = { model: "claude", max_tokens: 800, stream: true, messages };
            const original = structuredClone(body);
            const { observer, calls, advance } = warmer();
            try {
                observer.register({ ...target, body });
                await advance(5 * 60_000);
                expect(calls).toHaveLength(1);
                expect(calls[0].body).toEqual({
                    ...body,
                    max_tokens: 10,
                    stream: false,
                    messages: markToolUse
                        ? messages
                        : [messages[0], messages[1], { ...messages[2], content: messages[2].content.slice(0, 2) }],
                });
                expect(body).toEqual(original);
            } finally {
                observer.dispose();
            }
        }
    });

    /** Whether a request of chat `k` is still warmed after `withdrawal`, which comes while a call is in flight. */
    async function warmsAfter(withdrawal: Withdrawal, chat: "on the current card" | "on version v" | "unknown") {
        vi.useFakeTimers();
        const { observer, calls, advance } = warmer([], { hold: true });
        const versionId = chat === "on version v" ? "v" : null;
        observer.register(target, chat === "unknown" ? null : { characterId: "c", chatId: "k", versionId });
        await advance(5 * 60_000);
        expect(calls).toHaveLength(1);
        observer.withdraw(withdrawal);
        const { aborted } = calls[0].signal;
        calls[0].release();
        await advance(5 * 60_000);
        observer.dispose();
        return { aborted, calls: calls.length };
    }
    it.each([
        ["every request", {}, "on the current card"],
        ["its chat", { characterId: "c", chatId: "k" }, "on the current card"],
        ["its character", { characterId: "c" }, "on version v"],
        ["the current card", { characterId: "c", versionId: null }, "on the current card"],
        ["the saved card version its chat is on", { versionId: "v" }, "on version v"],
        ["another chat, when its own is unknown", { characterId: "c", chatId: "l" }, "unknown"],
    ] as const)("ends at once when something is taken back from %s", async (_, withdrawal, chat) => {
        expect(await warmsAfter(withdrawal, chat)).toEqual({ aborted: true, calls: 1 });
    });
    it.each([
        ["another chat of its character", { characterId: "c", chatId: "l" }, "on the current card"],
        ["another character", { characterId: "d" }, "on the current card"],
        ["the current card, with its chat on a saved version", { characterId: "c", versionId: null }, "on version v"],
        ["another saved version", { versionId: "w" }, "on version v"],
        ["a saved version, with its chat on the current card", { versionId: "v" }, "on the current card"],
    ] as const)("goes on when something is taken back from %s", async (_, withdrawal, chat) => {
        expect(await warmsAfter(withdrawal, chat)).toEqual({ aborted: false, calls: 2 });
    });

    it("stops without retries on HTTP error, malformed usage, or zero cache reads, and bounds concurrency and replacement", async () => {
        vi.useFakeTimers();
        for (const bad of [
            { status: 500 },
            { status: 200, body: "not-json" },
            { status: 200, body: JSON.stringify({ usage: { cache_read_input_tokens: 0 } }) },
            { throwError: new Error("socket closed") },
        ]) {
            const run = warmer([bad]);
            run.observer.register(target);
            await run.advance(5 * 60_000);
            await vi.advanceTimersByTimeAsync(1);
            expect(run.calls).toHaveLength(1);
            await run.advance(20 * 60_000);
            expect(run.calls).toHaveLength(1);
            run.observer.dispose();
        }

        // Keep at most one warming call in flight; a replacement registration aborts the prior call.
        const overlap = warmer([], { hold: true });
        overlap.observer.register(target);
        await overlap.advance(5 * 60_000);
        expect(overlap.calls).toHaveLength(1);
        await overlap.advance(10 * 60_000);
        expect(overlap.calls).toHaveLength(1);
        overlap.observer.register({ ...target, headers: { "x-api-key": "k2" } });
        expect(overlap.calls[0].signal.aborted).toBe(true);
        overlap.calls[0].release({ status: 500 });
        await vi.advanceTimersByTimeAsync(1);
        await overlap.advance(5 * 60_000);
        expect(overlap.calls).toHaveLength(2);
        expect(overlap.calls[1].headers["x-api-key"]).toBe("k2");
        overlap.observer.dispose();
        expect(overlap.calls[1].signal.aborted).toBe(true);
        overlap.observer.register(target);
        await overlap.advance(10 * 60_000);
        expect(overlap.calls).toHaveLength(2);

        const reset = warmer();
        reset.observer.register(target);
        reset.observer.reset();
        await reset.advance(10 * 60_000);
        expect(reset.calls).toHaveLength(0);
        reset.observer.register(target);
        await reset.advance(5 * 60_000);
        expect(reset.calls).toHaveLength(1);
        reset.observer.dispose();
    });
});

describe("the cache marker limit", () => {
    /** A request whose system blocks are named by their texts; `yields` name the markers that give way first. */
    const request = (texts: string[], yields: string[] = [], extra: Record<string, unknown> = {}) => ({
        ...extra,
        system: texts.map((text) => ({
            type: "text",
            text,
            cache_control: yields.includes(text) ? yieldingCacheControl({ type: "ephemeral" }) : { type: "ephemeral" },
        })),
        messages: [{ role: "user", content: [{ type: "text", text: "Hi" }] }],
    });
    const kept = (body: ReturnType<typeof request>) => {
        limitCacheControls(body);
        return body.system.flatMap((block) => (block.cache_control ? [block.text] : []));
    };
    const requestWide = { cache_control: { type: "ephemeral" } };

    it("keeps the first marker and the newest of four, three beside a request-wide one", () => {
        expect(kept(request(["a", "b", "c", "d"]))).toEqual(["a", "b", "c", "d"]);
        expect(kept(request(["a", "b", "c", "d", "e"]))).toEqual(["a", "c", "d", "e"]);
        expect(kept(request(["a", "b", "c", "d"], [], requestWide))).toEqual(["a", "c", "d"]);
        expect(kept(request(["a", "b", "c"], [], requestWide))).toEqual(["a", "b", "c"]);
    });

    it("takes a marker named to give way before any other, the last of them first, and no more than it must", () => {
        // Within the budget nothing gives way.
        expect(kept(request(["a", "b", "c", "d"], ["a"]))).toEqual(["a", "b", "c", "d"]);
        expect(kept(request(["a", "b", "c", "d"], ["a"], requestWide))).toEqual(["b", "c", "d"]);
        expect(kept(request(["a", "b", "c", "d", "e"], ["a"]))).toEqual(["b", "c", "d", "e"]);
        expect(kept(request(["a", "b", "c", "d"], ["a", "c"], requestWide))).toEqual(["a", "b", "d"]);
        expect(kept(request(["a", "b", "c", "d", "e"], ["a", "c"], requestWide))).toEqual(["b", "d", "e"]);
        // Once those are gone the others follow the standing rule.
        expect(kept(request(["a", "b", "c", "d", "e"], ["a"], requestWide))).toEqual(["b", "d", "e"]);
    });

    it("knows such a marker by its object, wherever the body carries it, and not by a copy", () => {
        const body = request(["a", "b", "c", "d"], ["a"], requestWide);
        const moved = { ...body, system: [...body.system] };
        expect(kept(moved)).toEqual(["b", "c", "d"]);
        // A copy made through JSON is an ordinary marker again.
        const copied = JSON.parse(JSON.stringify(request(["a", "b", "c", "d"], ["a"], requestWide)));
        expect(kept(copied)).toEqual(["a", "c", "d"]);
    });
});
