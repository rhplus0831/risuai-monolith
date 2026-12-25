// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTranslatorPreset } from "../../../shared/translatorPresets.ts";

vi.mock("src/ts/stores.svelte", async () => (await import("src/ts/tests/storesMock")).createStoresMock());
vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());
vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());
vi.mock("src/ts/process/request/request", async () =>
    (await import("src/ts/process/request/tests/requestMock")).createRequestMock(),
);

import { ParseMarkdown, postTranslationParse, trimMarkdown } from "src/ts/parser/parser.svelte";
import { isTransient } from "src/ts/parser/renderErrors";
import type { CapturedTransform } from "src/ts/parser/transformClient";
import * as transformClient from "src/ts/parser/transformClient";
import { globalFetch } from "src/ts/globalApi.svelte";
import { globalFetchFromResponse } from "src/ts/tests/globalApiMock";
import { requestChatData } from "src/ts/process/request/request";
import { settings } from "src/ts/storage/settingsViews.svelte";
import { installFlatDatabase } from "src/ts/storage/tests/installFlatDatabase";
import { LLMCacheStorage, llmTranslationCacheKey, translateHTML } from "./translator";

const provider = vi.fn<typeof fetch>();

beforeEach(() => {
    vi.clearAllMocks();
    provider.mockReset().mockImplementation(async () => Response.json([[["Translation"]]]));
    // The direct Google adapter goes through `globalFetch`; `provider` stands in for its transport.
    vi.mocked(globalFetch).mockImplementation((url, arg) => globalFetchFromResponse(provider, url, arg));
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
    });
});

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe("translateHTML render lifetime", () => {
    it("returns the original HTML on a cache-only LLM miss without calling the provider", async () => {
        settings.memoryTranslateMedia.translatorType = "llm";
        const read = vi.spyOn(LLMCacheStorage, "getItem").mockResolvedValue(null);
        const source = "<p>Uncached reply</p>";

        const result = await translateHTML(source, false, "", -1, false, null, undefined, true);

        expect(result).toBe(source);
        expect(read).toHaveBeenCalledOnce();
        expect(requestChatData).not.toHaveBeenCalled();
    });

    it("uses the row's current offset for edittrans CBS after the translation awaits", async () => {
        vi.stubGlobal("safeStructuredClone", structuredClone);
        vi.spyOn(performance, "now").mockReturnValue(0);
        let offset = 2;
        provider.mockImplementationOnce(async () => {
            offset = 22;
            return Response.json([[["Row 22"]]]);
        });
        const row = {
            type: "simple" as const,
            chaId: "row",
            customscript: [
                {
                    type: "edittrans",
                    in: "Row {{chatindex}}",
                    out: "Matched",
                    comment: "",
                    ableFlag: true,
                    flag: "<cbs>",
                },
            ],
        };
        const result = await translateHTML("<p>Repositioned</p>", false, row, () => offset, false, null);
        expect(result).toBe("<p>Matched</p>");
    });

    it("requests no provider work for an already aborted signal", async () => {
        const controller = new AbortController();
        controller.abort();
        await translateHTML("<p>Never requested</p>", false, "", -1, false, null, controller.signal).catch(
            () => undefined,
        );
        expect(provider).toHaveBeenCalledTimes(0);
        expect(requestChatData).toHaveBeenCalledTimes(0);
    });

    it("takes no further translation job after aborting at the first provider answer", async () => {
        const controller = new AbortController();
        const answers: ((response: Response) => void)[] = [];
        provider.mockImplementation(() => new Promise<Response>((resolve) => answers.push(resolve)));
        const paragraphs = Array.from({ length: 12 }, (_, i) => `<p>Queued paragraph ${i}</p>`);
        const translating = translateHTML(paragraphs.join(""), false, "", -1, false, null, controller.signal);
        const settled = translating.catch(() => undefined);
        // Workers take their shared slots asynchronously; let the first requests go out.
        await new Promise((resolve) => setTimeout(resolve, 0));
        const started = provider.mock.calls.length;
        // Hold all in-flight answers so there is still queued work when the first one arrives.
        expect(started).toBeGreaterThan(0);
        expect(started).toBeLessThan(paragraphs.length);
        provider.mockImplementation(async () => Response.json([[["Later answer"]]]));
        answers[0](Response.json([[["First answer"]]]));
        controller.abort();
        for (const answer of answers.slice(1)) answer(Response.json([[["In-flight answer"]]]));
        await settled;
        expect(provider).toHaveBeenCalledTimes(started);
        expect(requestChatData).toHaveBeenCalledTimes(0);
    });

    it("keeps a shared provider alive until both renders abort and fetches fresh after a late reply", async () => {
        vi.useFakeTimers();
        let answer!: (response: Response) => void;
        provider.mockReturnValueOnce(new Promise<Response>((resolve) => (answer = resolve)));
        const source = "<p>Shared cancelable paragraph</p>";
        const first = new AbortController();
        const last = new AbortController();
        const render = (signal?: AbortSignal) => translateHTML(source, false, "", -1, false, null, signal);
        const firstResult = render(first.signal).catch((error: unknown) => error);
        const lastResult = render(last.signal).catch((error: unknown) => error);
        try {
            await vi.advanceTimersByTimeAsync(0);
            expect(provider).toHaveBeenCalledOnce();
            const producer = provider.mock.calls[0][1]?.signal;

            first.abort();
            expect(await firstResult).toBe(first.signal.reason);
            expect(producer?.aborted).toBe(false);

            last.abort();
            expect(await lastResult).toBe(last.signal.reason);
            expect(producer?.aborted).toBe(true);
            answer(Response.json([[["Stale translation"]]]));
            await vi.advanceTimersByTimeAsync(0);
            expect(await render()).toBe("<p>Translation</p>");
            expect(provider).toHaveBeenCalledTimes(2);
        } finally {
            first.abort();
            last.abort();
            answer(Response.json([[["Late translation"]]]));
            await Promise.all([firstResult, lastResult]);
            vi.useRealTimers();
        }
    });

    it("marks a rejected direct Google fetch as transient", async () => {
        provider.mockRejectedValueOnce(new TypeError("Failed to fetch"));
        await expect(translateHTML("<p>Google failure</p>", false, "", -1, false, null)).rejects.toSatisfy(isTransient);
        expect(provider).toHaveBeenCalledTimes(1);
        expect(String(provider.mock.calls[0][0])).toMatch(/^https:\/\/translate.googleapis.com\//);
        expect(requestChatData).toHaveBeenCalledTimes(0);
    });

    it("rejects a direct Google HTTP 429 as transient and retries the same text without caching the error", async () => {
        const source = "<p>Google quota retry</p>";
        provider.mockResolvedValueOnce(
            Response.json({ error: { code: 429, message: "Quota exceeded" } }, { status: 429 }),
        );

        await expect(translateHTML(source, false, "", -1, false, null)).rejects.toSatisfy(isTransient);
        expect(provider).toHaveBeenCalledTimes(1);

        await expect(translateHTML(source, false, "", -1, false, null)).resolves.toBe("<p>Translation</p>");
        expect(provider).toHaveBeenCalledTimes(2);
        expect(new URL(String(provider.mock.calls[1][0])).searchParams.get("q")).toBe("Google quota retry");
    });

    it("uses the direct Google adapter after an experimental HTTP 429 page containing a result", async () => {
        settings.memoryTranslateMedia.useExperimentalGoogleTranslator = true;
        vi.mocked(globalFetch).mockResolvedValueOnce({
            ok: false,
            status: 429,
            headers: {},
            data: new TextEncoder().encode('<div class="result-container">Quota page text</div>'),
        });

        await expect(translateHTML("<p>Google experimental fallback</p>", false, "", -1, false, null)).resolves.toBe(
            "<p>Translation</p>",
        );
        expect(globalFetch).toHaveBeenCalledTimes(2);
        expect(globalFetch).toHaveBeenNthCalledWith(
            1,
            "https://translate.google.com/m?tl=ko&sl=en&q=Google%20experimental%20fallback",
            expect.objectContaining({ rawResponse: true }),
        );
        expect(provider).toHaveBeenCalledTimes(1);
        const directURL = new URL(String(provider.mock.calls[0][0]));
        expect(directURL.host).toBe("translate.googleapis.com");
        expect(directURL.searchParams.get("q")).toBe("Google experimental fallback");
    });

    it("marks a rejected LLM cache read as transient before any provider request", async () => {
        settings.memoryTranslateMedia.translatorType = "llm";
        const read = vi.spyOn(LLMCacheStorage, "getItem").mockRejectedValueOnce(new Error("Cache unavailable"));
        await expect(translateHTML("<p>LLM cache failure</p>", false, "", -1, false, null)).rejects.toSatisfy(
            isTransient,
        );
        expect(read).toHaveBeenCalledTimes(1);
        expect(provider).toHaveBeenCalledTimes(0);
        expect(requestChatData).toHaveBeenCalledTimes(0);
    });
});

describe("translateHTML document ownership", () => {
    it("replaces an editdisplay-rewritten combined paragraph in the parsed document", async () => {
        settings.memoryTranslateMedia.combineTranslation = true;
        const source = "<p>Paragraph rewritten after translation</p>";
        const dom = new DOMParser().parseFromString(source, "text/html");
        const originalParagraph = dom.body.firstElementChild;
        vi.spyOn(DOMParser.prototype, "parseFromString").mockReturnValueOnce(dom);
        const createElement = vi.spyOn(dom, "createElement");
        // Inserting a live-document element would adopt it, hiding where its markup was parsed.
        vi.spyOn(document, "createElement").mockImplementation(() => {
            throw new Error("Translation must create elements in the parsed document");
        });
        const transform: CapturedTransform = {
            chatRef: { chaId: "simple", chatId: "chat" },
            context: {
                characterId: "simple",
                chatId: "chat",
                presetId: "preset",
                modelPresetId: "model-preset",
                personaId: "persona",
                selectedPersonaId: "persona",
            },
            pluginContext: undefined,
            generation: 0,
            cacheGeneration: 0,
            noCache: false,
            locked: false,
            installVersion: 0,
            hadUnackedWork: false,
            mixedDisplay: false,
        };
        vi.spyOn(transformClient, "serverProcessScript").mockResolvedValueOnce({
            data: '<strong data-editdisplay="rewritten">Processed translation</strong>',
            emoChanged: false,
        });

        const result = await translateHTML(source, false, "", 7, false, transform);

        expect(transformClient.serverProcessScript).toHaveBeenCalledOnce();
        const replacement = dom.body.firstElementChild;
        expect(replacement).not.toBe(originalParagraph);
        expect(createElement.mock.results.map(({ value }) => value)).toContain(replacement);
        expect(replacement?.ownerDocument).toBe(dom);
        const rendered = new DOMParser().parseFromString(result, "text/html");
        expect(rendered.querySelector("p > strong[data-editdisplay='rewritten']")?.textContent?.trim()).toBe(
            "Processed translation",
        );
    });

    it("rebuilds combined paragraph lines with spans and breaks from the parsed document", async () => {
        settings.memoryTranslateMedia.combineTranslation = true;
        const translations = new Map([
            ["First combined line", "First translated line"],
            ["Second combined line", "Second translated line"],
            ["Third combined line", "Third translated line"],
        ]);
        provider.mockImplementation(async (input) => {
            const text = new URL(String(input)).searchParams.get("q");
            return Response.json([[[translations.get(text!)]]]);
        });
        const source = "<p>First combined line<br>\nSecond combined line<br>\nThird combined line</p>";
        const dom = new DOMParser().parseFromString(source, "text/html");
        vi.spyOn(DOMParser.prototype, "parseFromString").mockReturnValueOnce(dom);
        const createElement = vi.spyOn(dom, "createElement");
        vi.spyOn(document, "createElement").mockImplementation(() => {
            throw new Error("Translation must create elements in the parsed document");
        });

        const result = await translateHTML(source, false, "", -1, false, null);

        const rendered = new DOMParser().parseFromString(result, "text/html");
        const lines = [...rendered.querySelectorAll("p > span")];
        expect(lines.map((line) => line.textContent?.trim())).toEqual([
            "First translated line",
            "Second translated line",
            "Third translated line",
        ]);
        expect([...rendered.querySelector("p")!.children].map((node) => node.tagName)).toEqual([
            "SPAN",
            "BR",
            "SPAN",
            "BR",
            "SPAN",
            "BR",
        ]);
        const createdElements = createElement.mock.results.map(({ value }) => value);
        for (const node of dom.querySelectorAll("p > span, p > br")) {
            expect(createdElements).toContain(node);
            expect(node.ownerDocument).toBe(dom);
        }
    });
});

describe("a card's style sheet in a translated message", () => {
    const child = ".a > .b{color:red}";
    const scopedChild = ".chattext .x-risu-a > .x-risu-b{color:red;}";
    // The sanitizer drops a plain <style> that has a "<" in it.
    const image = `.a{background:url("data:image/svg+xml,<svg xmlns='x'/>")}`;
    const scopedImage = `.chattext .x-risu-a{background:url("data:image/svg+xml,<svg xmlns='x'/>");}`;
    const message = (css: string, tag = "<style>", text = "Hello") =>
        `${tag}${css}</style>\n\n<p class="b">${text}</p>`;
    const googleRequests = () => provider.mock.calls.map(([input]) => new URL(String(input)).searchParams.get("q"));
    const llmRequests = () =>
        vi.mocked(requestChatData).mock.calls.map(([request]) => request.formated.map((row) => row.content).join(""));

    /** What the row shows. With Legacy Translation on, Markdown comes before the translation. */
    async function shown(text: string, legacy = false) {
        const source = await ParseMarkdown(text, null, legacy ? "notrim" : "pretranslate");
        const translated = await translateHTML(source, false, "", -1, false, null);
        const html = trimMarkdown(legacy ? translated : await postTranslationParse(translated));
        return new DOMParser().parseFromString(`<body>${html}`, "text/html").body;
    }
    const styles = (body: HTMLElement) => [...body.querySelectorAll("style")].map((style) => style.textContent);

    beforeEach(() => {
        settings.ui.returnCSSError = true;
        vi.spyOn(performance, "now").mockReturnValue(0);
        provider.mockImplementation(async (input) =>
            Response.json([[[`Translated ${new URL(String(input)).searchParams.get("q")}`]]]),
        );
        // Browsers escape the text of every element in XML; happy-dom leaves a style's as it is.
        const serialize = XMLSerializer.prototype.serializeToString;
        vi.spyOn(XMLSerializer.prototype, "serializeToString").mockImplementation(function (root) {
            for (const style of (root as Document).querySelectorAll("style")) {
                style.textContent = style.textContent
                    .replaceAll("&", "&amp;")
                    .replaceAll("<", "&lt;")
                    .replaceAll(">", "&gt;");
            }
            return serialize.call(this, root);
        });
        const entries = new Map<string, unknown>();
        vi.spyOn(LLMCacheStorage, "getItem").mockImplementation(async (key) => (entries.get(key) ?? null) as never);
        vi.spyOn(LLMCacheStorage, "setItem").mockImplementation(async (key, value) => {
            entries.set(key, value);
            return value;
        });
        vi.mocked(requestChatData).mockImplementation(async (request) => ({
            type: "success",
            result: String(request.formated.at(-1)!.content).replace("Hello", "Translated Hello"),
        }));
    });

    it.each([
        ["before Markdown", "<style>", false],
        ["before Markdown, with a tag only the HTML parser reads as a style", "<style/data-card>", false],
        ["after Markdown (Legacy Translation)", "<style>", true],
    ])("keeps its rules, and Google gets the text alone, translated %s", async (order, tag, legacy) => {
        // A text of its own: the tab remembers Google's answers.
        const text = `Hello ${order}`;
        const body = await shown(message(child, tag, text), legacy);

        expect(body.textContent).not.toContain("CSS ERROR");
        expect(styles(body)).toEqual([scopedChild]);
        expect(body.querySelector("p.x-risu-b")?.textContent).toBe(`Translated ${text}`);
        expect(googleRequests()).toEqual([text]);
    });

    it("keeps its rules inside a paragraph that is translated in one piece", async () => {
        settings.memoryTranslateMedia.combineTranslation = true;
        const body = await shown(`<p class="b">Hello in a paragraph<style>${child}</style></p>`);

        expect(styles(body)).toEqual([scopedChild]);
        expect(googleRequests()).toEqual(["Hello in a paragraph"]);
    });

    it("stays out of the model's request and keeps its rules", async () => {
        settings.memoryTranslateMedia.translatorType = "llm";
        const body = await shown(message(image));

        expect(styles(body)).toEqual([scopedImage]);
        expect(body.querySelector("p.x-risu-b")?.textContent).toBe("Translated Hello");
        expect(llmRequests()).toEqual(['<style-data style-index="0"></style-data>\n\n<p class="x-risu-b">Hello</p>']);
    });

    it("is readable in the request of a preset with Send Text As-Is", async () => {
        settings.memoryTranslateMedia.translatorType = "llm";
        settings.translatorPresets.items[0].sendTextAsIs = true;
        const body = await shown(message(child, '<style media="all">'));

        expect(llmRequests()).toEqual([`<style media="all">${child}</style>\n\n<p class="x-risu-b">Hello</p>`]);
        expect(styles(body)).toEqual([scopedChild]);
    });

    it("is whole again in a translation cached with the restored sheet in its key", async () => {
        settings.memoryTranslateMedia.translatorType = "llm";
        const source = `<style>${scopedImage}</style>\n\n<p class="x-risu-b">Hello</p>`;
        await LLMCacheStorage.setItem(llmTranslationCacheKey(source), source.replace("Hello", "Corrected"));

        const body = await shown(message(image));

        expect(body.querySelector("p.x-risu-b")?.textContent).toBe("Corrected");
        expect(styles(body)).toEqual([scopedImage]);
        expect(requestChatData).not.toHaveBeenCalled();
    });

    it("finds that translation when the sheet has a picture from another server, which only the page leaves out", async () => {
        settings.memoryTranslateMedia.translatorType = "llm";
        const rule = "background:url(https://author.example/a.png)";
        const source = `<style>.chattext .x-risu-a{${rule};}</style>\n\n<p class="x-risu-b">Hello</p>`;
        await LLMCacheStorage.setItem(llmTranslationCacheKey(source), source.replace("Hello", "Corrected"));

        const body = await shown(message(`.a{${rule}}`));

        expect(body.querySelector("p.x-risu-b")?.textContent).toBe("Corrected");
        expect(requestChatData).not.toHaveBeenCalled();
        expect(styles(body)[0]).toMatch(
            /^\.chattext \.x-risu-a\{background:url\("data:image\/svg\+xml;held=\w+,"\);\}$/,
        );
    });

    it("leaves the request and the cache key of a message with a picture from another server as they were", async () => {
        settings.memoryTranslateMedia.translatorType = "llm";
        const picture = '<img src="https://author.example/a.png" loading="lazy" decoding="async">';
        const body = await shown(`<img src="https://author.example/a.png">\n\nHello`);

        expect(llmRequests()).toEqual([`${picture}\n\nHello`]);
        expect(await LLMCacheStorage.getItem(llmTranslationCacheKey(`${picture}\n\nHello`))).toBe(
            `${picture}\n\nTranslated Hello`,
        );
        expect(body.querySelector("img")!.getAttribute("src")).toMatch(/^data:image\/svg\+xml;held=/);
    });
});
