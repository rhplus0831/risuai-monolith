// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTranslatorPreset } from "../../../shared/translatorPresets.ts";

vi.mock("src/ts/stores.svelte", async () => (await import("src/ts/tests/storesMock")).createStoresMock());
vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());
vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());
vi.mock("src/ts/network/auxFetch", () => ({ auxFetch: vi.fn(), auxFetchJson: vi.fn() }));
vi.mock("src/ts/process/request/request", async () =>
    (await import("src/ts/process/request/tests/requestMock")).createRequestMock(),
);

import { isTransient } from "src/ts/parser/renderErrors";
import { alertError } from "src/ts/alert";
import { globalFetch } from "src/ts/globalApi.svelte";
import { auxFetchJson } from "src/ts/network/auxFetch";
import { globalFetchFromResponse } from "src/ts/tests/globalApiMock";
import { installFlatDatabase } from "src/ts/storage/tests/installFlatDatabase";
import { llmSecretState, setMaskedSecrets } from "src/ts/storage/llmSecrets.svelte";
import { maskSecrets } from "../../../shared/llmSecrets.ts";
import { createInputTranslation } from "src/ts/process/inputTranslation.svelte";
import { translate, translateHTML } from "./translator";

const provider = vi.fn<typeof fetch>();
const open = new Set<{ text: string; answer: (response?: Response) => void }>();
const renders: Promise<void>[] = [];
let peak = 0;
let draining = false;

const paragraphs = (prefix: string, count = 20) => Array.from({ length: count }, (_, i) => `${prefix} ${i}`);
const html = (texts: string[]) => texts.map((text) => `<p>${text}</p>`).join("");
const translated = (texts: string[]) => html(texts.map((text) => `Translated ${text}`));
const requestedTexts = () => provider.mock.calls.map(([input]) => new URL(String(input)).searchParams.get("q"));
const quotaError = () => Response.json({ error: { code: 429, message: "Quota exceeded" } }, { status: 429 });

function observe(work: Promise<string>) {
    const view: { value?: string; error?: unknown } = {};
    renders.push(
        work.then(
            (value) => {
                view.value = value;
            },
            (error) => {
                view.error = error;
            },
        ),
    );
    return view;
}

function render(texts: string[], signal?: AbortSignal) {
    return observe(translateHTML(html(texts), false, "", -1, false, null, signal));
}

/**
 * Installs the settings; `storedKeys` is the plaintext the server holds for `secrets`, which the tab
 * sees only as its masked status (the mirror's credential leaves stay `""`).
 */
function installTranslationSettings(overrides: object = {}, storedKeys: Record<string, unknown> = {}) {
    llmSecretState.queue.length = 0;
    setMaskedSecrets(maskSecrets(storedKeys, "secrets"), [], "secrets");
    installFlatDatabase({
        characters: [],
        enabledModules: [],
        modules: [],
        translatorType: "google",
        translator: "ko",
        translatorInputLanguage: "en",
        useExperimentalGoogleTranslator: false,
        combineTranslation: false,
        translatorPresets: [createTranslatorPreset("Translate", { id: "translate", prompt: "{{slot::content}}" })],
        translatorPresetId: "translate",
        ...overrides,
    });
}

beforeEach(() => {
    vi.useFakeTimers();
    open.clear();
    renders.length = 0;
    peak = 0;
    draining = false;
    provider.mockReset().mockImplementation((input) => {
        const text = new URL(String(input)).searchParams.get("q")!;
        return new Promise<Response>((resolve) => {
            const request = {
                text,
                answer: (response = Response.json([[[`Translated ${text}`]]])) => {
                    if (open.delete(request)) resolve(response);
                },
            };
            open.add(request);
            peak = Math.max(peak, open.size);
            if (draining) request.answer();
        });
    });
    // The direct Google adapter goes through `globalFetch`; `provider` stands in for its transport.
    vi.mocked(globalFetch)
        .mockReset()
        .mockImplementation((url, arg) => globalFetchFromResponse(provider, url, arg));
    // A provider whose key is stored goes through the server's auxiliary operation instead.
    vi.mocked(auxFetchJson)
        .mockReset()
        .mockImplementation((_op, url, init = {}) =>
            globalFetchFromResponse(provider, url, {
                method: init.method,
                headers: init.headers,
                abortSignal: init.signal,
            }),
        );
    installTranslationSettings();
});

afterEach(async () => {
    // Even a failed assertion must release every shared worker permit before the next test.
    draining = true;
    for (const request of [...open]) request.answer();
    await vi.advanceTimersByTimeAsync(0);
    await Promise.all(renders);
    await vi.advanceTimersByTimeAsync(0);
    expect(open.size).toBe(0);
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe("composer provider requests", () => {
    it.each([false, true])(
        "translates only the final prefix and cancels superseded work (reverse=%s)",
        async (reverse) => {
            const source = reverse ? "translation" : "main";
            const destination = reverse ? "main" : "translation";
            const text = { main: "", translation: "" };
            const runner = createInputTranslation({
                translate,
                isExperimental: () => false,
                enabled: () => true,
                getText: (field) => text[field],
                setText: (field, value) => (text[field] = value),
                getChatKey: () => "a",
            });

            for (const character of "draft") {
                text[source] += character;
                void runner.run(reverse);
                await vi.advanceTimersByTimeAsync(50);
            }
            await vi.advanceTimersByTimeAsync(300);
            expect(requestedTexts()).toEqual(["draft"]);
            const [first] = open;
            text[source] += "!";
            void runner.run(reverse);
            expect(provider.mock.calls[0][1]?.signal?.aborted).toBe(true);
            first.answer();
            await vi.advanceTimersByTimeAsync(300);
            expect(text[destination]).toBe("");
            expect(requestedTexts()).toEqual(["draft", "draft!"]);
            const [last] = open;
            last.answer();
            await vi.advanceTimersByTimeAsync(0);
            expect(text[destination]).toBe("Translated draft!");
        },
    );

    it("queues behind ten providers and leaves a joined render running when the composer cancels", async () => {
        const blockers = paragraphs("Composer blockers", 10);
        render(blockers);
        await vi.advanceTimersByTimeAsync(0);
        const source = "Shared composer text";
        const controller = new AbortController();
        const composer = observe(translate(source, false, controller.signal));
        const joined = render([source]);
        await vi.advanceTimersByTimeAsync(0);
        expect(requestedTexts()).toEqual(blockers);
        controller.abort();
        const [first] = open;
        first.answer();
        await vi.advanceTimersByTimeAsync(0);
        expect(composer.error).toBe(controller.signal.reason);
        expect(requestedTexts()).toEqual([...blockers, source]);
        for (const request of [...open]) request.answer();
        await vi.advanceTimersByTimeAsync(0);
        expect(joined).toEqual({ value: translated([source]) });
    });
});

describe("provider request deadlines", () => {
    it("admits the eleventh render at 60 s, fails joined renders, and lets the timed-out text be retried", async () => {
        const source = "Silent rendered translation";
        const first = render([source]);
        await vi.advanceTimersByTimeAsync(1_000);
        const [held] = open;
        expect(requestedTexts()).toEqual([source]);

        const blockers = paragraphs("Deadline blockers", 9);
        render(blockers);
        const joined = render([source]);
        const controller = new AbortController();
        const cancelled = render([source], controller.signal);
        const eleventhText = "Waiting eleventh render";
        const eleventh = render([eleventhText]);
        await vi.advanceTimersByTimeAsync(0);
        const reason = new Error("Render cancelled");
        controller.abort(reason);
        await vi.advanceTimersByTimeAsync(58_999);
        expect(requestedTexts()).toEqual([source, ...blockers]);
        expect(first).toEqual({});
        expect(joined).toEqual({});
        expect(eleventh).toEqual({});
        expect(cancelled.error).toBe(reason);

        await vi.advanceTimersByTimeAsync(1);
        expect(requestedTexts()).toEqual([source, ...blockers, eleventhText]);
        expect(provider.mock.calls[0][1]?.signal?.aborted).toBe(true);
        expect(first.error).toSatisfy(isTransient);
        expect(joined.error).toBe(first.error);

        // A late reply from the expired fetch must not warm the pair cache.
        held.answer();
        [...open].find((request) => request.text === eleventhText)!.answer();
        await vi.advanceTimersByTimeAsync(0);
        expect(eleventh).toEqual({ value: translated([eleventhText]) });

        const retried = render([source]);
        await vi.advanceTimersByTimeAsync(0);
        expect(requestedTexts()).toEqual([source, ...blockers, eleventhText, source]);
        [...open].find((request) => request.text === source)!.answer();
        await vi.advanceTimersByTimeAsync(0);
        expect(retried).toEqual({ value: translated([source]) });
    });

    it("ends a composer-first DeepL flight and its joined render at 60 s", async () => {
        installTranslationSettings(
            { translatorType: "deepl", deeplOptions: { key: "", freeApi: true } },
            { deeplOptions: { key: "fixture-key" } },
        );
        const source = "Silent composer translation";
        const composer = observe(translate(source, false));
        await vi.advanceTimersByTimeAsync(0);
        expect(auxFetchJson).toHaveBeenCalledExactlyOnceWith(
            "deepl-free-translate",
            "https://api-free.deepl.com/v2/translate",
            expect.anything(),
        );
        expect(JSON.stringify(vi.mocked(auxFetchJson).mock.calls[0])).not.toContain("fixture-key");
        const joined = render([source]);

        await vi.advanceTimersByTimeAsync(59_999);
        expect(auxFetchJson).toHaveBeenCalledOnce();
        expect(globalFetch).not.toHaveBeenCalled();
        expect(composer).toEqual({});
        expect(joined).toEqual({});

        await vi.advanceTimersByTimeAsync(1);
        expect(composer.error).toSatisfy(isTransient);
        expect(joined.error).toBe(composer.error);
        expect(provider.mock.calls[0][1]?.signal?.aborted).toBe(true);
    });

    it("aborts a silent experimental Google fetch at 60 s", async () => {
        installTranslationSettings({ useExperimentalGoogleTranslator: true });
        render(["Silent experimental Google translation"]);
        await vi.advanceTimersByTimeAsync(59_999);
        expect(provider).toHaveBeenCalledOnce();
        const [[url, init]] = provider.mock.calls;
        expect(String(url)).toMatch(/^https:\/\/translate\.google\.com\/m\?/);
        expect(init?.signal?.aborted).toBe(false);

        await vi.advanceTimersByTimeAsync(1);
        expect(init?.signal?.aborted).toBe(true);
    });

    it("starts the DeepLX deadline after its three-second slot wait", async () => {
        installTranslationSettings({
            translatorType: "deeplX",
            noWaitForTranslate: false,
            deeplXOptions: { url: "https://deeplx.test", token: "" },
        });
        const first = render(["First DeepLX slot"]);
        const held = render(["Second DeepLX slot"]);
        try {
            await vi.advanceTimersByTimeAsync(2_999);
            expect(provider.mock.calls.map(([url]) => url)).toEqual(["https://deeplx.test/translate"]);
            const [firstRequest] = open;
            firstRequest.answer(Response.json({ data: "Translated first DeepLX slot" }));

            await vi.advanceTimersByTimeAsync(1);
            expect(provider.mock.calls.map(([url]) => url)).toEqual(Array(2).fill("https://deeplx.test/translate"));
            expect(first).toEqual({ value: "<p>Translated first DeepLX slot</p>" });
            const signal = provider.mock.calls[1][1]?.signal;

            await vi.advanceTimersByTimeAsync(59_999);
            expect(held).toEqual({});
            expect(signal?.aborted).toBe(false);

            await vi.advanceTimersByTimeAsync(1);
            expect(held.error).toSatisfy(isTransient);
            expect(signal?.aborted).toBe(true);
        } finally {
            // Let a reserved slot reach the mock even if an earlier assertion failed.
            await vi.advanceTimersByTimeAsync(3_000);
        }
    });
});

describe("rendered provider worker limit", () => {
    it("retries unshared siblings while joining the composer flight and reusing a completed paragraph", async () => {
        const source = paragraphs("Failed render retry", 4);
        const controller = new AbortController();
        const failed = render(source, controller.signal);
        const producerError = observe(translate(source[0], false));
        const composer = observe(translate(source[2], false));
        await vi.advanceTimersByTimeAsync(0);
        const [failure, unshared, shared, completed] = open;
        expect(requestedTexts()).toEqual(source);

        completed.answer();
        await vi.advanceTimersByTimeAsync(0);
        failure.answer(quotaError());
        await vi.advanceTimersByTimeAsync(0);
        expect(failed.error).toBe(producerError.error);
        expect(failed.error).toSatisfy(isTransient);
        expect(controller.signal.aborted).toBe(false);
        expect(provider.mock.calls[1][1]?.signal?.aborted).toBe(true);
        expect(provider.mock.calls[2][1]?.signal?.aborted).toBe(false);
        expect(composer).toEqual({});

        unshared.answer();
        await vi.advanceTimersByTimeAsync(0);
        const retry = render(source, controller.signal);
        await vi.advanceTimersByTimeAsync(0);
        expect(requestedTexts()).toEqual([...source, source[0], source[1]]);
        expect(retry).toEqual({});

        shared.answer();
        for (const request of [...open]) request.answer();
        await vi.advanceTimersByTimeAsync(0);
        expect(composer).toEqual({ value: `Translated ${source[2]}` });
        expect(retry).toEqual({ value: translated(source) });
        expect(open.size).toBe(0);
    });

    it("stops a pending sibling from taking the next chunk after a failure", async () => {
        const firstChunk = "Pending sibling first chunk";
        const nextChunk = "Pending sibling next chunk";
        const failed = render(["Chunk sibling failure", `${firstChunk}\n\n${nextChunk}`]);
        await vi.advanceTimersByTimeAsync(0);
        const [failure, sibling] = open;
        expect(requestedTexts()).toEqual(["Chunk sibling failure", firstChunk]);

        failure.answer(quotaError());
        await vi.advanceTimersByTimeAsync(0);
        expect(isTransient(failed.error)).toBe(true);
        expect([...open]).toEqual([sibling]);

        sibling.answer();
        await vi.advanceTimersByTimeAsync(0);
        expect(requestedTexts()).toEqual(["Chunk sibling failure", firstChunk]);
        expect(open.size).toBe(0);
    });

    it("withdraws failed queued paragraphs and releases both abandoned permits to an unrelated render", async () => {
        const blockerSource = paragraphs("Failure ordering blockers", 8);
        const blockers = render(blockerSource);
        await vi.advanceTimersByTimeAsync(0);
        const source = paragraphs("Failure ordering paragraphs", 10);
        const failed = render(source);
        await vi.advanceTimersByTimeAsync(0);
        const requested = [...open].slice(8);
        expect(requestedTexts()).toEqual([...blockerSource, ...source.slice(0, 2)]);
        expect(open.size).toBe(10);

        const unrelatedSource = paragraphs("Failure ordering unrelated", 3);
        const unrelated = render(unrelatedSource);
        await vi.advanceTimersByTimeAsync(0);
        expect(provider).toHaveBeenCalledTimes(10);

        requested[0].answer(quotaError());
        await vi.advanceTimersByTimeAsync(0);
        expect(isTransient(failed.error)).toBe(true);
        expect(provider.mock.calls[9][1]?.signal?.aborted).toBe(true);
        expect(requestedTexts()).toEqual([...blockerSource, ...source.slice(0, 2), ...unrelatedSource.slice(0, 2)]);
        expect(unrelated).toEqual({});

        for (const request of [...open]) request.answer();
        await vi.advanceTimersByTimeAsync(0);
        expect(requestedTexts()).toEqual([...blockerSource, ...source.slice(0, 2), ...unrelatedSource]);
        for (const request of [...open]) request.answer();
        await vi.advanceTimersByTimeAsync(0);
        expect(blockers).toEqual({ value: translated(blockerSource) });
        expect(unrelated).toEqual({ value: translated(unrelatedSource) });
        expect(open.size).toBe(0);
    });

    it("preserves a queued paragraph shared with another render and the composer when its attempt fails", async () => {
        const blockerSource = paragraphs("Shared failure blockers", 9);
        render(blockerSource);
        await vi.advanceTimersByTimeAsync(0);
        const source = paragraphs("Shared failure paragraphs", 3);
        const failed = render(source);
        await vi.advanceTimersByTimeAsync(0);
        const failure = [...open].at(-1)!;
        expect(requestedTexts()).toEqual([...blockerSource, source[0]]);

        const joined = render([source[1]]);
        const composer: { value?: string; error?: unknown } = {};
        renders.push(
            translate(source[1], false).then(
                (value) => {
                    composer.value = value;
                },
                (error) => {
                    composer.error = error;
                },
            ),
        );
        const unrelatedSource = ["Shared failure unrelated"];
        const unrelated = render(unrelatedSource);
        await vi.advanceTimersByTimeAsync(0);
        expect(provider).toHaveBeenCalledTimes(10);

        failure.answer(quotaError());
        await vi.advanceTimersByTimeAsync(0);
        expect(isTransient(failed.error)).toBe(true);
        expect(requestedTexts()).toEqual([...blockerSource, source[0], source[1]]);
        expect(joined).toEqual({});
        expect(composer).toEqual({});
        expect(open.size).toBe(10);

        const shared = [...open].find((request) => request.text === source[1])!;
        shared.answer();
        await vi.advanceTimersByTimeAsync(0);
        expect(joined).toEqual({ value: translated([source[1]]) });
        expect(composer).toEqual({ value: `Translated ${source[1]}` });
        expect(requestedTexts()).toEqual([...blockerSource, source[0], source[1], ...unrelatedSource]);
        for (const request of [...open]) request.answer();
        await vi.advanceTimersByTimeAsync(0);
        expect(unrelated).toEqual({ value: translated(unrelatedSource) });
        expect(requestedTexts().filter((text) => text === source[1])).toHaveLength(1);
        expect(peak).toBe(10);
        expect(open.size).toBe(0);
    });

    it("renders a warm pair-cache hit while ten unrelated provider requests remain open", async () => {
        const source = ["Warm cache bypass"];
        const warming = render(source);
        await vi.advanceTimersByTimeAsync(0);
        expect(provider).toHaveBeenCalledTimes(1);
        for (const request of [...open]) request.answer();
        await vi.advanceTimersByTimeAsync(0);
        expect(warming).toEqual({ value: translated(source) });

        const blockers = render(paragraphs("Warm cache blockers", 10));
        await vi.advanceTimersByTimeAsync(0);
        expect(provider).toHaveBeenCalledTimes(11);
        expect(open.size).toBe(10);

        const cached = render(source);
        await vi.advanceTimersByTimeAsync(0);
        expect(cached).toEqual({ value: translated(source) });
        expect(provider).toHaveBeenCalledTimes(11);
        expect(open.size).toBe(10);
        expect(blockers).toEqual({});
    });

    it("translates ten identical paragraphs with one provider request and one permit", async () => {
        const source = Array.from({ length: 10 }, () => "Identical paragraph producer");
        const repeated = render(source);
        await vi.advanceTimersByTimeAsync(0);
        expect(provider).toHaveBeenCalledTimes(1);
        expect(open.size).toBe(1);
        const [sharedRequest] = open;

        // One producer leaves nine permits free; the tenth unrelated request must wait.
        const otherSources = paragraphs("Identical paragraph blockers", 10);
        const others = render(otherSources);
        await vi.advanceTimersByTimeAsync(0);
        expect(provider).toHaveBeenCalledTimes(10);
        expect(open.size).toBe(10);
        expect(repeated).toEqual({});
        expect(others).toEqual({});

        sharedRequest.answer();
        await vi.advanceTimersByTimeAsync(0);
        expect(repeated).toEqual({ value: translated(source) });
        expect(provider).toHaveBeenCalledTimes(11);
        expect(open.size).toBe(10);
        expect(peak).toBe(10);

        for (const request of [...open]) request.answer();
        await vi.advanceTimersByTimeAsync(0);
        expect(others).toEqual({ value: translated(otherSources) });
        expect(provider).toHaveBeenCalledTimes(11);
        expect(open.size).toBe(0);
    });

    it("shares ten provider slots across three concurrent translations of twenty paragraphs", async () => {
        const sources = ["First render", "Second render", "Third render"].map((prefix) => paragraphs(prefix));
        const callers = sources.map((source) => render(source));
        await vi.advanceTimersByTimeAsync(0);
        expect(provider).toHaveBeenCalledTimes(10);
        expect(open.size).toBe(10);
        expect(peak).toBe(10);

        // Each wave is held at the provider so the peak is observed before any answer can hide it.
        for (let wave = 0; wave < 6; wave += 1) {
            for (const request of [...open]) request.answer();
            await vi.advanceTimersByTimeAsync(0);
            expect(open.size).toBeLessThanOrEqual(10);
        }
        expect(peak).toBe(10);
        expect(provider).toHaveBeenCalledTimes(60);
        expect(callers).toEqual(sources.map((source) => ({ value: translated(source) })));
        expect(open.size).toBe(0);
    });

    it("aborts an admitted producer after its only caller leaves and ignores its late reply", async () => {
        const source = "Abandoned paragraph";
        const controller = new AbortController();
        const abandoned = render([source], controller.signal);
        await vi.advanceTimersByTimeAsync(0);
        const [held] = open;
        const producerSignal = provider.mock.calls[0][1]?.signal;

        controller.abort();
        await vi.advanceTimersByTimeAsync(0);
        expect(abandoned.error).toBe(controller.signal.reason);
        expect(producerSignal?.aborted).toBe(true);

        const fresh = render([source]);
        await vi.advanceTimersByTimeAsync(0);
        expect(requestedTexts()).toEqual([source, source]);
        const replacement = [...open].at(-1)!;
        held.answer(Response.json([[["Stale answer"]]]));
        await vi.advanceTimersByTimeAsync(0);

        const joined = render([source]);
        await vi.advanceTimersByTimeAsync(0);
        expect(requestedTexts()).toEqual([source, source]);
        expect(joined).toEqual({});
        replacement.answer();
        await vi.advanceTimersByTimeAsync(0);
        expect(fresh).toEqual({ value: translated([source]) });
        expect(joined).toEqual(fresh);
    });

    it("aborts deeplX slot waits immediately and rolls back unclaimed slots without stalling later requests", async () => {
        vi.setSystemTime(new Date("2030-06-01T00:00:00Z"));
        installTranslationSettings({
            translatorType: "deeplX",
            noWaitForTranslate: false,
            deeplXOptions: { url: "https://deeplx.example", token: "" },
        });
        const start = Date.now();
        const sentAt: { text: string; elapsed: number }[] = [];
        vi.mocked(globalFetch).mockImplementation(async (_url, arg) => {
            const text = String((arg?.body as { text?: string } | undefined)?.text ?? "");
            sentAt.push({ text, elapsed: Date.now() - start });
            return { ok: true, data: { data: `DX:${text}` }, headers: {}, status: 200 };
        });

        // First call claims t = 0 and sets next free slot to t = 3000.
        const first = translate("first-line", false);
        await vi.advanceTimersByTimeAsync(0);
        await expect(first).resolves.toBe("DX:first-line");
        expect(sentAt).toEqual([{ text: "first-line", elapsed: 0 }]);

        // Pre-aborted call must reject before advancing the slot timer.
        const preAborted = new AbortController();
        preAborted.abort(new DOMException("Pre-aborted", "AbortError"));
        await expect(translate("skipped-pre", false, preAborted.signal)).rejects.toThrow("Pre-aborted");

        // Mid-wait call claims t = 3000 (advancing next slot to 6000), then aborts at t = 500 and rolls back to 3000.
        const midWait = new AbortController();
        const pendingMid = translate("skipped-mid", false, midWait.signal);
        await vi.advanceTimersByTimeAsync(500);
        midWait.abort(new DOMException("Cancelled mid-wait", "AbortError"));
        await expect(pendingMid).rejects.toThrow("Cancelled mid-wait");

        // Subsequent live request at t = 500 should fire at t = 3000 (2500 ms later), not t = 6000.
        const third = translate("third-line", false);
        await vi.advanceTimersByTimeAsync(2499);
        expect(sentAt).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(1);
        await expect(third).resolves.toBe("DX:third-line");
        expect(sentAt).toEqual([
            { text: "first-line", elapsed: 0 },
            { text: "third-line", elapsed: 3000 },
        ]);
    });
});

describe("DeepLX request spacing", () => {
    /** Records when each text is sent; the dates keep these tests clear of slots other tests reserved. */
    function recordSends(now: string) {
        vi.setSystemTime(new Date(now));
        installTranslationSettings({
            translatorType: "deeplX",
            noWaitForTranslate: false,
            deeplXOptions: { url: "https://deeplx.example", token: "" },
        });
        const start = Date.now();
        const sent: { text: string; at: number }[] = [];
        vi.mocked(globalFetch).mockImplementation(async (_url, arg) => {
            const { text } = arg!.body as { text: string };
            sent.push({ text, at: Date.now() - start });
            return { ok: true, data: { data: `DX:${text}` }, headers: {}, status: 200 };
        });
        return sent;
    }

    it("gives back every slot of requests cancelled together, so the next one waits only for the last sent", async () => {
        const sent = recordSends("2031-06-01T00:00:00Z");
        await observeSent("sent");
        const cancel = new AbortController();
        const waiting = ["a", "b", "c"].map((text) => observe(translate(text, false, cancel.signal)));
        await vi.advanceTimersByTimeAsync(500);
        cancel.abort(new DOMException("Cancelled", "AbortError"));
        await vi.advanceTimersByTimeAsync(0);
        expect(waiting.map(({ error }) => error)).toEqual(Array(3).fill(cancel.signal.reason));

        const next = observe(translate("next", false));
        await vi.advanceTimersByTimeAsync(2_500);
        expect(next).toEqual({ value: "DX:next" });
        expect(sent).toEqual([
            { text: "sent", at: 0 },
            { text: "next", at: 3_000 },
        ]);
    });

    it("keeps sent requests three seconds apart when a request between them is cancelled", async () => {
        const sent = recordSends("2032-06-01T00:00:00Z");
        await observeSent("first");
        const cancel = new AbortController();
        const cancelled = observe(translate("cancelled", false, cancel.signal));
        const kept = ["second", "third"].map((text) => observe(translate(text, false)));
        await vi.advanceTimersByTimeAsync(500);
        cancel.abort(new DOMException("Cancelled", "AbortError"));
        await vi.advanceTimersByTimeAsync(0);
        expect(cancelled.error).toBe(cancel.signal.reason);
        kept.push(observe(translate("fourth", false)));

        await vi.advanceTimersByTimeAsync(20_000);
        expect(kept).toEqual(["second", "third", "fourth"].map((text) => ({ value: `DX:${text}` })));
        expect(sent.map(({ text }) => text)).toEqual(["first", "second", "third", "fourth"]);
        const gaps = sent.slice(1).map(({ at }, index) => at - sent[index].at);
        expect(Math.min(...gaps)).toBeGreaterThanOrEqual(3_000);
    });

    async function observeSent(text: string) {
        const view = observe(translate(text, false));
        await vi.advanceTimersByTimeAsync(0);
        expect(view).toEqual({ value: `DX:${text}` });
    }
});

describe("DeepL and DeepLX failures", () => {
    const failed = { message: "Quota exceeded", code: 456 };
    it.each([
        { name: "DeepL", translatorType: "deepl", title: "an object payload", ok: false, data: failed },
        { name: "DeepLX", translatorType: "deeplX", title: "an object payload", ok: false, data: failed },
        { name: "DeepL", translatorType: "deepl", title: "no translation", ok: true, data: { translations: [] } },
        { name: "DeepL", translatorType: "deepl", title: "another shape", ok: true, data: { detail: "maintenance" } },
        { name: "DeepLX", translatorType: "deeplX", title: "a null translation", ok: true, data: { data: null } },
        { name: "DeepLX", translatorType: "deeplX", title: "an empty answer", ok: true, data: null },
    ])("alerts $name's answer as JSON and keeps the source for $title (ok $ok)", async ({ ok, data, ...provider }) => {
        installTranslationSettings({
            translatorType: provider.translatorType,
            noWaitForTranslate: true,
            deeplOptions: { key: "", freeApi: true },
            deeplXOptions: { url: "https://deeplx.example", token: "" },
        });
        vi.mocked(alertError).mockClear();
        vi.mocked(globalFetch).mockResolvedValue({ ok, data, headers: {}, status: ok ? 200 : 456 });
        const source = `Source for ${provider.name} with ${provider.title}`;
        await expect(translate(source, false)).resolves.toBe(source);
        expect(alertError).toHaveBeenCalledOnce();
        const message = String(vi.mocked(alertError).mock.calls[0][0]);
        expect(message).toMatch(/^ERR::/);
        expect(message).toContain(JSON.stringify(data));
    });
});
