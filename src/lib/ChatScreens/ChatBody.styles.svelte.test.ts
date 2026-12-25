// @vitest-environment happy-dom

import { flushSync, mount, unmount, type ComponentProps } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import MarkdownIt from "markdown-it";
import DOMPurify from "dompurify";
import type { Window as HappyDOMWindow } from "happy-dom";
import { language } from "src/lang";
import * as parser from "src/ts/parser/parser.svelte";

// `ChatBody` under a chat screen's `ChatStyleRegistry`: the rows' `<style>`s are placeholders, one
// shared sheet per distinct CSS sits in the provider's container, ordered as the rows' copies were,
// retained across a row's re-render and released at its unmount. Without a registry a row keeps its
// own `<style>`. The parser is real: `ParseMarkdown` decodes the styles. This file is
// `.svelte.test.ts` so the props can be `$state` and change on the mounted rows.

const styleRegistryOverride = vi.hoisted(() => ({
    current: null as import("src/ts/parser/chatStyles").ChatStyleRegistry | null,
}));

vi.mock("src/ts/storage/database.svelte", () => ({ appVer: "1234.5.67" }));
vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());
// `stores.svelte` runs module effects over the selection and the chat; nothing under test reads it.
vi.mock("src/ts/stores.svelte", async () => (await import("src/ts/tests/storesMock")).createStoresMock({}));
vi.mock("src/ts/parser/chatStyles", async (original) => {
    const actual = await original<typeof import("src/ts/parser/chatStyles")>();
    return {
        ...actual,
        getChatStyleRegistry: () => actual.getChatStyleRegistry() ?? styleRegistryOverride.current,
    };
});
vi.mock("src/ts/translator/translator", () => ({
    applyEdittransToStoredTranslation: (text: string) => text,
    getLLMCache: async () => null,
    translateHTML: vi.fn(async (html: string) => html),
}));
vi.mock("src/ts/parser/transformClient", () => ({ captureTransform: () => null }));
// The parser imports from `alert` and `util` too: partial and real, so a decode never trips on a mock.
vi.mock("src/ts/alert", async (original) => ({
    ...(await original<typeof import("src/ts/alert")>()),
    alertError: vi.fn(),
}));

import { applySyncedCharacter, findCharacter, updateCharacter } from "src/ts/storage/characterStore.svelte";
import { appendMessage, selectChat } from "src/ts/storage/chatStore.svelte";
import { answerMedia, mediaQuestion } from "src/ts/parser/remoteMediaTrust.svelte";
import { resetRecords } from "src/ts/storage/records.svelte";
import { selectCharacter, selectPersona } from "src/ts/storage/selection.svelte";
import { installFlatDatabaseWithChats } from "src/ts/storage/tests/installFlatDatabase";
import { settings } from "src/ts/storage/settingsViews.svelte";
import {
    allowCssImportHost,
    removeCssImportHost,
    resetCssImportTrustState,
    cssImportTrust,
} from "src/ts/parser/cssImportTrust.svelte";
import { translateHTML } from "src/ts/translator/translator";
import ChatBody from "./ChatBody.svelte";
import ChatStyleProviderFixture from "./tests/ChatStyleProviderFixture.svelte";
import { ChatStyleRegistry } from "src/ts/parser/chatStyles";

type Body = { id: string; idx: number; msgDisplay: string };

const RED = ".chattext .x-risu-probe{color:red;}";
const BLUE = ".chattext .x-risu-probe{color:blue;}";
const styled = (css: string, text: string) => `<style>${css}</style>\n\n<p class="probe">${text}</p>`;

const mounted: ReturnType<typeof mount>[] = [];
let registry: ChatStyleRegistry;

// The decode's CBS budget (`CLIENT_CBS_LIMITS`) allows 2 s of `performance.now()` per parse; a
// starved test worker could reach it and get the decoder's fallback instead of the sheet. A stopped
// clock leaves only the work limit, which these small sheets never reach.
beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.spyOn(performance, "now").mockReturnValue(0);
    styleRegistryOverride.current = null;
    vi.mocked(translateHTML)
        .mockReset()
        .mockImplementation(async (html: string) => html);
    settings.ui.allowedCssImportHosts = [];
    settings.memoryTranslateMedia.legacyTranslation = false;
    settings.memoryTranslateMedia.translateBeforeHTMLFormatting = false;
    resetCssImportTrustState();
});
afterEach(async () => {
    for (const instance of mounted.splice(0)) await unmount(instance);
    registry?.destroy();
    styleRegistryOverride.current = null;
    document.body.innerHTML = "";
    settings.ui.allowedCssImportHosts = [];
    resetCssImportTrustState();
    vi.restoreAllMocks();
    vi.useRealTimers();
});

/** Waits (timer by timer, so the parser's awaits settle) until `ready` holds. */
async function until(ready: () => boolean) {
    for (let round = 0; round < 50; round++) {
        flushSync();
        if (ready()) return;
        await vi.advanceTimersByTimeAsync(0);
    }
    flushSync();
    expect(ready()).toBe(true);
}

const sheets = () => Array.from(registry.container.children).map((sheet) => sheet.textContent);
const rowStyles = (target: Element, id: string) =>
    Array.from(target.querySelectorAll(`[data-body="${id}"] style`)).map((style) => style.textContent);
const rendered = (target: Element, id: string) => target.querySelector(`[data-body="${id}"] p.x-risu-probe`) !== null;

function render(bodies: Body[]) {
    registry = new ChatStyleRegistry();
    const target = document.createElement("div");
    document.body.append(target);
    const props = $state({ registry, bodies });
    mounted.push(mount(ChatStyleProviderFixture, { target, props }));
    flushSync();
    return { target, props };
}

describe("ChatBody under a chat style registry", () => {
    it("updates mounted styles when image visibility changes", async () => {
        const previous = settings.ui.hideAllImages;
        const visible = ".chattext .x-risu-probe{background-image:url(picture.png);color:red;}";
        try {
            settings.ui.hideAllImages = false;
            const text = styled(".probe{background-image:url(picture.png);color:red}", "row");
            render([{ id: "row", idx: 0, msgDisplay: text }]);
            await until(() => sheets()[0] === visible);

            settings.ui.hideAllImages = true;
            await until(() => sheets()[0] === RED);
            expect(sheets()).toEqual([RED]);

            settings.ui.hideAllImages = false;
            await until(() => sheets()[0] === visible);
            expect(sheets()).toEqual([visible]);
        } finally {
            settings.ui.hideAllImages = previous;
        }
    });

    it("refreshes shared styles immediately on approval, revocation, and synchronized grants", async () => {
        const imported = '@import "https://live.example/a.css";';
        const { target } = render([{ id: "a", idx: 0, msgDisplay: styled(imported + ".probe{color:red}", "hello") }]);
        await until(() => rendered(target, "a"));
        const body = target.querySelector('[data-body="a"]');
        expect(sheets()).toEqual([RED]);
        allowCssImportHost("live.example");
        await until(() => sheets().some((css) => css?.includes(imported) === true));
        expect(sheets()).toEqual([imported + RED]);
        removeCssImportHost("live.example");
        await until(() => sheets().length === 1 && sheets()[0] === RED);
        settings.ui.allowedCssImportHosts = ["live.example"];
        await until(() => sheets().some((css) => css?.includes(imported) === true));
        settings.ui.allowedCssImportHosts = [];
        await until(() => sheets().length === 1 && sheets()[0] === RED);
        expect(target.querySelector('[data-body="a"]')).toBe(body);
    });
    it("shares scoped CSS and sanitized attributes from an attributed message style", async () => {
        const { target } = render([
            {
                id: "a",
                idx: 0,
                msgDisplay:
                    '<style media="all" onload="bad()">body{display:none}.probe{color:red}</style><p class="probe">hello</p>',
            },
        ]);
        await until(() => rendered(target, "a"));
        expect(sheets()).toEqual([".chattext body{display:none;}" + RED]);
        expect(registry.container.firstElementChild?.getAttribute("media")).toBe("all");
        expect(registry.container.firstElementChild?.hasAttribute("onload")).toBe(false);
        expect(rowStyles(target, "a")).toEqual(["/**/"]);
    });

    it("shares one sheet between rows of the same style and leaves placeholders in the rows", async () => {
        const { target } = render([
            { id: "b", idx: 1, msgDisplay: styled(".probe{color:red}", "newer") },
            { id: "a", idx: 0, msgDisplay: styled(".probe{color:red}", "older") },
        ]);
        await until(() => rendered(target, "a") && rendered(target, "b"));
        expect(sheets()).toEqual([RED]);
        expect(rowStyles(target, "a")).toEqual(["/**/"]);
        expect(rowStyles(target, "b")).toEqual(["/**/"]);
        expect(target.querySelector("[data-rows]")?.textContent).not.toContain("color");
        expect(target.lastElementChild?.lastElementChild).toBe(registry.container);
    });

    it("orders distinct sheets as the rows' copies were: newest message first, the greeting last", async () => {
        const { target } = render([
            { id: "n", idx: 2, msgDisplay: styled(".probe{color:red}", "newest") },
            { id: "o", idx: 0, msgDisplay: styled(".probe{color:blue}", "oldest") },
            { id: "g", idx: -1, msgDisplay: styled(".probe{color:green}", "greeting") },
        ]);
        await until(() => ["n", "o", "g"].every((id) => rendered(target, id)));
        await Promise.resolve();
        expect(sheets()).toEqual([RED, BLUE, ".chattext .x-risu-probe{color:green;}"]);
    });

    it("keeps the same sheet element across a row's re-render with the same style", async () => {
        const { target, props } = render([{ id: "a", idx: 0, msgDisplay: styled(".probe{color:red}", "one") }]);
        await until(() => rendered(target, "a"));
        const element = registry.container.firstElementChild;
        expect(element?.textContent).toBe(RED);

        props.bodies = [{ id: "a", idx: 0, msgDisplay: styled(".probe{color:red}", "two") }];
        await until(() => target.querySelector('[data-body="a"] p.x-risu-probe')?.textContent === "two");
        await Promise.resolve();
        expect(Array.from(registry.container.children)).toEqual([element]);
    });

    it("replaces the sheet when the row's style changes, and releases it at the row's unmount", async () => {
        const { target, props } = render([
            { id: "a", idx: 0, msgDisplay: styled(".probe{color:red}", "red") },
            { id: "b", idx: 1, msgDisplay: styled(".probe{color:red}", "red too") },
        ]);
        await until(() => rendered(target, "a") && rendered(target, "b"));
        expect(sheets()).toEqual([RED]);

        props.bodies = [
            { id: "a", idx: 0, msgDisplay: styled(".probe{color:blue}", "blue") },
            { id: "b", idx: 1, msgDisplay: styled(".probe{color:red}", "red too") },
        ];
        await until(() => target.querySelector('[data-body="a"] p.x-risu-probe')?.textContent === "blue");
        await Promise.resolve();
        expect(sheets()).toEqual([RED, BLUE]);

        props.bodies = [{ id: "a", idx: 0, msgDisplay: styled(".probe{color:blue}", "blue") }];
        flushSync();
        await Promise.resolve();
        expect(sheets()).toEqual([BLUE]);

        props.bodies = [];
        flushSync();
        await Promise.resolve();
        expect(sheets()).toEqual([]);
    });

    it("keeps a row's own <style> without a registry", async () => {
        const target = document.createElement("div");
        document.body.append(target);
        const props = $state({
            msgDisplay: styled(".probe{color:red}", "alone"),
            role: "char",
            translated: false,
            translating: false,
            retranslate: false,
        });
        mounted.push(mount(ChatBody, { target, props }));
        await until(() => target.querySelector("p.x-risu-probe") !== null);
        expect(Array.from(target.querySelectorAll("style")).map((style) => style.textContent)).toEqual([RED]);
    });

    it.each(["shared", "inline"] as const)(
        "regenerates non-legacy pretranslation on approval and blocks stale deferred imports after revocation (%s styles)",
        async (styleMode) => {
            const imported = '@import "https://live.example/a.css";';
            // A translator gets the whole sheet, encoded; the policy decides what the shown sheet holds.
            const encoded = `<risu-style>${Buffer.from(`${imported}.probe{color:red}`).toString("hex")}</risu-style>`;
            const pendingTranslations: {
                source: string;
                signal: AbortSignal | undefined;
                resolve: (html: string) => void;
            }[] = [];
            vi.mocked(translateHTML).mockImplementation(
                (html: string, _fromUser, _char, _chatId, _retranslate, _transform, signal) =>
                    new Promise<string>((resolve) => {
                        pendingTranslations.push({ source: html, signal, resolve });
                    }),
            );

            const target = document.createElement("div");
            target.className = "chattext";
            document.body.append(target);
            if (styleMode === "shared") {
                registry = new ChatStyleRegistry();
                const host = document.createElement("div");
                host.hidden = true;
                document.body.append(host);
                registry.attach(host);
                styleRegistryOverride.current = registry;
            }

            const renderedStyles = () =>
                styleMode === "shared"
                    ? sheets()
                    : Array.from(target.querySelectorAll("style")).map((style) => style.textContent);

            const props = $state({
                msgDisplay: styled(imported + ".probe{color:red}", "hello"),
                role: "char",
                translated: true,
                translating: false,
                retranslate: false,
                autoTranslate: true,
                renderRevision: 0,
            });
            mounted.push(mount(ChatBody, { target, props }));

            // The initial denied render shows the sheet without its @import.
            await until(() => pendingTranslations.length === 1);
            expect(pendingTranslations[0].source).toContain(encoded);
            pendingTranslations[0].resolve(pendingTranslations[0].source.replace("hello", "denied-translated"));
            await until(() => target.querySelector("p.x-risu-probe")?.textContent === "denied-translated");
            expect(renderedStyles()).toEqual([RED]);

            // Approving the host translates msgDisplay again and restores @import.
            allowCssImportHost("live.example");
            await until(() => pendingTranslations.length === 2);
            expect(pendingTranslations[1].source).toContain(encoded);
            pendingTranslations[1].resolve(pendingTranslations[1].source.replace("hello", "approved-translated"));
            await until(() => target.querySelector("p.x-risu-probe")?.textContent === "approved-translated");
            expect(renderedStyles()).toEqual([imported + RED]);

            // Start a new approved translation, defer it, and revoke before it resolves.
            props.renderRevision += 1;
            flushSync();
            await until(() => pendingTranslations.length === 3);
            const staleApproved = pendingTranslations[2];
            expect(staleApproved.source).toContain(encoded);
            expect(staleApproved.signal?.aborted).toBe(false);

            settings.ui.allowedCssImportHosts = [];
            await until(() => pendingTranslations.length === 4);
            expect(staleApproved.signal?.aborted).toBe(true);
            // Pending display immediately drops the revoked import before the new translation settles.
            expect(renderedStyles().some((css) => css?.includes(imported) === true)).toBe(false);

            const freshRevoked = pendingTranslations[3];
            expect(freshRevoked.source).toContain(encoded);
            freshRevoked.resolve(freshRevoked.source.replace("hello", "revoked-translated"));
            await until(() => target.querySelector("p.x-risu-probe")?.textContent === "revoked-translated");
            expect(renderedStyles()).toEqual([RED]);

            // Resolve the older deferred approved translation last: it must never reach inline or shared sheets.
            staleApproved.resolve(staleApproved.source.replace("hello", "stale-approved"));
            await vi.advanceTimersByTimeAsync(20);
            flushSync();
            expect(target.querySelector("p.x-risu-probe")?.textContent).toBe("revoked-translated");
            expect(renderedStyles()).toEqual([RED]);
            expect(
                Array.from(target.querySelectorAll("style")).some((style) => style.textContent?.includes(imported)),
            ).toBe(false);
            if (styleMode === "shared") {
                expect(sheets().some((css) => css?.includes(imported) === true)).toBe(false);
            }
        },
    );
});

async function finishedBody(
    msgDisplay: string,
    overrides: Partial<ComponentProps<typeof ChatBody>> = {},
    target = document.createElement("div"),
) {
    target.className = "chattext";
    document.body.append(target);
    const instance = mount(ChatBody, {
        target,
        props: {
            msgDisplay,
            role: "char",
            translated: false,
            translating: false,
            retranslate: false,
            displayCbsReady: true,
            ...overrides,
        },
    });
    mounted.push(instance);
    flushSync();
    await vi.advanceTimersByTimeAsync(0);
    await instance.whenRendered();
    flushSync();
    return {
        target,
        async close() {
            mounted.splice(mounted.indexOf(instance), 1);
            await unmount(instance);
            target.remove();
        },
    };
}

function newScreenRegistry() {
    registry = new ChatStyleRegistry();
    const host = document.createElement("div");
    document.body.append(host);
    registry.attach(host);
    styleRegistryOverride.current = registry;
    return registry;
}

describe("ChatBody stored bilingual Markdown", () => {
    it("keeps emphasized sentences on both sides of a single pair", async () => {
        const { target } = await finishedBody("_그녀는 웃었다. 그녀는 떠났다._", {
            storedPath: true,
            storedTranslationShown: true,
            bilingual: {
                source: "*She smiles. She walks away.*",
                options: { sentenceBreaks: { sentencesPerParagraph: 1 } },
            },
        });
        const pairs = target.querySelectorAll(".x-risu-bilingual-pair");
        expect(pairs).toHaveLength(1);
        expect([...pairs[0].querySelectorAll("em")].map((el) => el.textContent)).toEqual([
            "She smiles. She walks away.",
            "그녀는 웃었다. 그녀는 떠났다.",
        ]);
    });

    it("renders both tables as one pair and keeps the next paragraph aligned", async () => {
        newScreenRegistry();
        const { target } = await finishedBody("이름 | 점수\n:-- | --:\n별 | 1\n\n끝", {
            storedPath: true,
            storedTranslationShown: true,
            bilingual: {
                source: "| Name | Points |\n| --- | --- |\n| Star | 1 |\n| Moon | 2 |\n\nEnd",
                options: { emphasize: "translation" },
            },
        });
        const pairs = target.querySelectorAll(".x-risu-bilingual-pair");
        expect(pairs).toHaveLength(2);
        expect(pairs[0].querySelector(".x-risu-bilingual-translation th")?.textContent).toBe("이름");
        expect(pairs[0].querySelectorAll(".x-risu-bilingual-muted tbody tr")).toHaveLength(2);
        expect(pairs[1].querySelector(".x-risu-bilingual-muted")?.textContent?.trim()).toBe("End");
    });

    it("keeps disclosure bodies inside the corresponding sanitized and collapsed details", async () => {
        const { target } = await finishedBody("<details>\n<summary>제목</summary>\n본문\n</details>", {
            storedPath: true,
            storedTranslationShown: true,
            bilingual: {
                source: '<details class="extra">\n<summary>Title</summary>\n\nHidden. Still hidden.\n\n</details>',
                options: { sentenceBreaks: { sentencesPerParagraph: 1 } },
            },
        });
        const disclosures = target.querySelectorAll("details");
        expect(disclosures).toHaveLength(2);
        expect(disclosures[0].classList.contains("x-risu-extra")).toBe(true);
        expect(disclosures[0].hasAttribute("open")).toBe(false);
        expect(disclosures[0].textContent).toContain("Hidden. Still hidden.");
        expect(disclosures[1].closest(".x-risu-bilingual-muted")).not.toBeNull();
        expect(disclosures[1].textContent).toContain("본문");
    });

    it("keeps the reply's reasoning folded above the pairs", async () => {
        const { target } = await finishedBody("안녕\n잘 가", {
            storedPath: true,
            storedTranslationShown: true,
            bilingual: { source: "<Thoughts>\nfirst plan\n\nsecond plan\n</Thoughts>\n\nHello\nBye", options: {} },
        });
        const disclosures = target.querySelectorAll("details");
        expect(disclosures).toHaveLength(1);
        expect(disclosures[0].textContent).toContain("first plan");
        expect(disclosures[0].textContent).toContain("second plan");
        expect(
            [...target.querySelectorAll(".x-risu-bilingual-pair")].map((pair) =>
                pair.textContent?.trim().split(/\s*\n\s*/),
            ),
        ).toEqual([
            ["Hello", "안녕"],
            ["Bye", "잘 가"],
        ]);
    });

    it("closes a trailing fence before inserting the translated side", async () => {
        const { target } = await finishedBody("번역", {
            storedPath: true,
            storedTranslationShown: true,
            bilingual: { source: "```\ncode", options: {} },
        });
        expect(target.querySelector("pre code")?.textContent?.trim()).toBe("code");
        expect(target.querySelector(".x-risu-bilingual-translation")?.textContent?.trim()).toBe("번역");
    });
});

describe("ChatBody finished styles across remounts", () => {
    it("reacquires cached style descriptors in a new screen registry without restoring styles again", async () => {
        const firstRegistry = newScreenRegistry();
        const source =
            '<style media="screen" onload="bad()">.probe{color:red}</style><p class="probe">Finished descriptor remount</p>';
        const first = await finishedBody(source);
        expect(sheets()).toEqual([RED]);
        expect(firstRegistry.container.firstElementChild?.getAttribute("media")).toBe("screen");
        expect(firstRegistry.container.firstElementChild?.hasAttribute("onload")).toBe(false);
        await first.close();
        expect(firstRegistry.container.children).toHaveLength(0);
        firstRegistry.destroy();
        newScreenRegistry();
        const markdown = vi.spyOn(MarkdownIt.prototype, "render");
        const sanitize = vi.spyOn(DOMPurify, "sanitize");
        const second = await finishedBody(source);
        expect(second.target.querySelector("p.x-risu-probe")?.textContent).toBe("Finished descriptor remount");
        expect(second.target.querySelector("style")?.textContent).toBe("/**/");
        expect(sheets()).toEqual([RED]);
        expect(registry.container.firstElementChild?.getAttribute("media")).toBe("screen");
        expect(registry.container.firstElementChild?.hasAttribute("onload")).toBe(false);
        expect(markdown).not.toHaveBeenCalled();
        expect(sanitize).not.toHaveBeenCalled();
        await second.close();
        expect(sheets()).toEqual([]);
    });

    it("bypasses finished reuse for CBS in ordinary and hex-encoded styles even when history-free", async () => {
        const markdown = vi.spyOn(MarkdownIt.prototype, "render");
        const sanitize = vi.spyOn(DOMPurify, "sanitize");
        // History-free CBS still must run each time; only isCbsPlainText permits style reuse.
        const css = ".probe{color:{{lower::RED}}}";
        for (const style of [`<style>${css}</style>`, `<risu-style>${Buffer.from(css).toString("hex")}</risu-style>`]) {
            const source = `${style}<p class="probe">Finished CBS bypass</p>`;
            const first = await finishedBody(source);
            expect(first.target.querySelector("style")?.textContent).toBe(RED);
            await first.close();
            markdown.mockClear();
            sanitize.mockClear();
            const second = await finishedBody(source);
            expect(second.target.querySelector("style")?.textContent).toBe(RED);
            expect(second.target.querySelector("p.x-risu-probe")?.textContent).toBe("Finished CBS bypass");
            expect(markdown).toHaveBeenCalled();
            expect(sanitize).toHaveBeenCalled();
            await second.close();
        }
    });

    it("keeps separate legacy entries for equal translations of different prepared sources", async () => {
        settings.memoryTranslateMedia.legacyTranslation = true;
        vi.mocked(translateHTML).mockResolvedValue("<p>Same legacy result</p>");
        const sanitize = vi.spyOn(DOMPurify, "sanitize");
        for (const [source, trims] of [
            ["Legacy source A", 1],
            ["Legacy source B", 1],
            ["Legacy source A", 0],
        ] as const) {
            sanitize.mockClear();
            const row = await finishedBody(source, { translated: true, autoTranslate: true });
            expect(row.target.textContent).toBe("Same legacy result");
            expect(sanitize).toHaveBeenCalledTimes(trims);
            await row.close();
        }
    });

    it("replays blocked imports to the banner on a finished cache hit", async () => {
        const source = styled(
            '@import "https://finished-blocked.example/theme.css";.probe{color:red}',
            "Finished blocked import replay",
        );
        const first = await finishedBody(source);
        expect(first.target.querySelector("style")?.textContent).toBe(RED);
        expect(cssImportTrust.pendingCssImportHosts).toEqual([
            { host: "finished-blocked.example", sampleUrl: "https://finished-blocked.example/theme.css" },
        ]);
        await first.close();
        resetCssImportTrustState();
        expect(cssImportTrust.pendingCssImportHosts).toEqual([]);
        const markdown = vi.spyOn(MarkdownIt.prototype, "render");
        const sanitize = vi.spyOn(DOMPurify, "sanitize");
        const second = await finishedBody(source);
        expect(second.target.querySelector("style")?.textContent).toBe(RED);
        expect(cssImportTrust.pendingCssImportHosts).toEqual([
            { host: "finished-blocked.example", sampleUrl: "https://finished-blocked.example/theme.css" },
        ]);
        expect(markdown).not.toHaveBeenCalled();
        expect(sanitize).not.toHaveBeenCalled();
    });

    it("reprepares styled rows on policy changes while leaving plain prose settled", async () => {
        const parse = vi.spyOn(parser, "ParseMarkdown");
        const plainText = "Finished plain policy independence";
        const imported = '@import "https://finished-policy.example/theme.css";';
        const styledText = styled(imported + ".probe{color:red}", "Finished policy refresh");
        const plain = await finishedBody(plainText);
        const styledRow = await finishedBody(styledText);
        expect(styledRow.target.querySelector("style")?.textContent).toBe(RED);
        parse.mockClear();
        allowCssImportHost("finished-policy.example");
        await until(() => styledRow.target.querySelector("style")?.textContent === imported + RED);
        expect(parse.mock.calls.map((call) => call[0])).toContain(styledText);
        expect(parse.mock.calls.map((call) => call[0])).not.toContain(plainText);
        expect(plain.target.textContent?.trim()).toBe(plainText);
        parse.mockClear();
        removeCssImportHost("finished-policy.example");
        await until(() => styledRow.target.querySelector("style")?.textContent === RED);
        expect(parse.mock.calls.map((call) => call[0])).toContain(styledText);
        expect(parse.mock.calls.map((call) => call[0])).not.toContain(plainText);
        expect(plain.target.textContent?.trim()).toBe(plainText);
    });

    it("misses finished entries after image visibility, custom quotes or language labels change", async () => {
        const saved = {
            hide: settings.ui.hideAllImages,
            quotes: settings.ui.customQuotes,
            quoteData: settings.ui.customQuotesData,
            unformat: settings.ui.unformatQuotes,
            blockquote: settings.ui.blockquoteStyling,
            cot: language.cot,
        };
        try {
            settings.ui.hideAllImages = false;
            settings.ui.customQuotes = false;
            settings.ui.unformatQuotes = true;
            settings.ui.blockquoteStyling = false;
            language.cot = "Original thoughts";
            const source = 'Finished settings remount "hello" <img src="/finished.png"> <Thoughts>reason</Thoughts>';
            const first = await finishedBody(source);
            expect(first.target.querySelector('img[src="/finished.png"]')).not.toBeNull();
            expect(first.target.textContent).toContain("“hello”");
            expect(first.target.querySelector("summary")?.textContent).toBe("Original thoughts");
            await first.close();
            // Change one independent key input at a time, keeping the prepared source unchanged.
            const markdown = vi.spyOn(MarkdownIt.prototype, "render");
            settings.ui.hideAllImages = true;
            const hidden = await finishedBody(source);
            expect(hidden.target.querySelector('img[src="/finished.png"]')).toBeNull();
            expect(markdown).toHaveBeenCalled();
            await hidden.close();
            markdown.mockClear();
            settings.ui.customQuotes = true;
            settings.ui.customQuotesData = ["«", "»", "‹", "›"];
            const quoted = await finishedBody(source);
            expect(quoted.target.textContent).toContain("«hello»");
            expect(markdown).toHaveBeenCalled();
            await quoted.close();
            markdown.mockClear();
            language.cot = "Changed thoughts";
            const localized = await finishedBody(source);
            expect(localized.target.querySelector("summary")?.textContent).toBe("Changed thoughts");
            expect(markdown).toHaveBeenCalled();
        } finally {
            settings.ui.hideAllImages = saved.hide;
            settings.ui.customQuotes = saved.quotes;
            settings.ui.customQuotesData = saved.quoteData;
            settings.ui.unformatQuotes = saved.unformat;
            settings.ui.blockquoteStyling = saved.blockquote;
            language.cot = saved.cot;
        }
    });
});

it("on append trims only the style whose CBS reads the chat length", async () => {
    const ref = { chaId: "owner", chatId: "chat" };
    const message = [
        { role: "char", chatId: "stable", data: styled(".probe{color:red}/* {{nosuchfn}} */", "fixed") },
        { role: "char", chatId: "count", data: styled(".probe{z-index:{{lastmessageid}}}", "live") },
    ];
    installFlatDatabaseWithChats({
        characters: [{ chaId: ref.chaId, type: "character", name: "Owner", chats: [{ id: ref.chatId, message }] }],
    });
    selectChat(ref.chaId, ref.chatId);
    selectCharacter(ref.chaId);
    try {
        render(message.map(({ chatId, data }, idx) => ({ id: chatId, idx, msgDisplay: data })));
        await until(() => sheets().length === 2);
        expect(sheets()[0]).toContain("z-index:1");
        const trim = vi.spyOn(parser, "trimMarkdownSharingStyles");
        appendMessage(ref, { role: "char", chatId: "more", data: "Next" });
        await until(() => !!sheets()[0]?.includes("z-index:2"));
        expect(trim).toHaveBeenCalledOnce();
    } finally {
        resetRecords();
    }
});

describe("ChatBody and media from other servers", () => {
    const card = { chaId: "card", chatId: "card-chat" };
    const twin = { chaId: "twin", chatId: "twin-chat" };
    const group = { chaId: "group", chatId: "group-chat" };
    const author = "https://author.example";
    const CLOSED = "data:image/svg+xml;held";

    beforeEach(() => {
        installFlatDatabaseWithChats({
            personas: [{ id: "me", name: "Nora", personaPrompt: "Lives alone in Riga", icon: "" }],
            characters: [card, twin, group].map(({ chaId, chatId }) => ({
                chaId,
                type: chaId === "group" ? "group" : "character",
                name: chaId,
                characters: ["card"],
                chats: [{ id: chatId, message: [] }],
            })),
        });
        selectPersona("me");
        selectChat(card.chaId, card.chatId);
        selectCharacter(card.chaId);
        newScreenRegistry();
    });
    afterEach(() => resetRecords());

    /** A row in a chat, with its element as `Chat` passes it. */
    async function row(msgDisplay: string, chatRef = card, overrides: Partial<ComponentProps<typeof ChatBody>> = {}) {
        const target = document.createElement("div");
        const body = await finishedBody(msgDisplay, { chatRef, bodyRoot: target, ...overrides }, target);
        return { ...body, sources: () => sources(target) };
    }
    const sources = (target: Element) =>
        [...target.querySelectorAll("img, iframe")].map((media) =>
            media.getAttribute("src")!.replace(/(;held)[^]*/, "$1"),
        );
    const allow = (servers: string[], { chaId } = card) =>
        updateCharacter(chaId, { remoteMedia: { allowed: servers, refused: [] } });
    const asked = ({ chaId } = card) => mediaQuestion(chaId).map(({ server }) => server);

    it("shows a greeting without a request that carries the persona, and asks about its server", async () => {
        const url = `${author}/a.png?p={{persona}}`;
        const text = parser.risuChatParserForDisplay(
            `<img src="${url}"><p style="background:url(${url})">hi</p>\n\n<style>.a{background:url("${url}")}</style>`,
        );
        expect(text).toContain("Riga");
        const { target } = await row(text);
        const page = target.innerHTML + registry.container.innerHTML;
        expect(page).not.toContain("author.example/");
        expect(page).not.toContain("Riga");
        expect(mediaQuestion(card.chaId)).toEqual([
            { server: "author.example", href: `${author}/a.png?p=Lives%20alone%20in%20Riga` },
        ]);
    });

    it("opens media for the card that was answered, not for another with the same text, also from the cache", async () => {
        const text = `Two cards, one text <img src="${author}/twin.png">`;
        const first = await row(text);
        expect(first.sources()).toEqual([CLOSED]);
        allow(["author.example"]);
        flushSync();
        expect(first.sources()).toEqual([`${author}/twin.png`]);
        expect(asked()).toEqual([]);
        await first.close();

        const markdown = vi.spyOn(MarkdownIt.prototype, "render");
        const other = await row(text, twin);
        expect(other.sources()).toEqual([CLOSED]);
        expect(asked(twin)).toEqual(["author.example"]);
        const again = await row(text);
        expect(again.sources()).toEqual([`${author}/twin.png`]);
        expect(markdown).not.toHaveBeenCalled();
    });

    it("asks for the chat of a group as a whole, and keeps the answer with the group", async () => {
        const { sources } = await row(`<img src="${author}/member.png">`, group, { character: card.chaId });
        expect(asked()).toEqual([]);
        expect(asked(group)).toEqual(["author.example"]);
        answerMedia(group.chaId, ["author.example"], []);
        flushSync();
        expect(sources()).toEqual([`${author}/member.png`]);
        expect(findCharacter(card.chaId)!.remoteMedia).toBeUndefined();
    });

    it("opens media in a body outside the message rows, which knows only the open chat", async () => {
        const target = document.createElement("div");
        await finishedBody(`<img src="${author}/ooc.png">`, { mediaRoot: target }, target);
        expect(sources(target)).toEqual([CLOSED]);
        expect(asked()).toEqual(["author.example"]);
        allow(["author.example"]);
        flushSync();
        expect(sources(target)).toEqual([`${author}/ooc.png`]);
    });

    it("follows an answer that is withdrawn, and one that another device sends", async () => {
        allow(["author.example"]);
        const { sources } = await row(`<img src="${author}/a.png"><img src="https://b.example/b.png">`);
        expect(sources()).toEqual([`${author}/a.png`, CLOSED]);
        allow([]);
        flushSync();
        expect(sources()).toEqual([CLOSED, CLOSED]);
        expect(asked()).toEqual(["author.example", "b.example"]);

        const { chaId, ...record } = $state.snapshot(findCharacter(card.chaId)!);
        applySyncedCharacter(chaId, { ...record, chaId, remoteMedia: { allowed: ["b.example"], refused: [] } });
        flushSync();
        expect(sources()).toEqual([CLOSED, "https://b.example/b.png"]);
        expect(asked()).toEqual(["author.example"]);
    });

    it("puts back a frame, and leaves no second one behind when the body changes around it", async () => {
        const frame = "https://www.youtube.com/embed/abc";
        const browserSettings = (window as unknown as HappyDOMWindow).happyDOM.settings;
        browserSettings.disableIframePageLoading = true;
        try {
            const target = document.createElement("div");
            document.body.append(target);
            const props = $state({
                msgDisplay: `<iframe src="${frame}"></iframe><img src="/own.webp">`,
                role: "char",
                translated: false,
                translating: false,
                retranslate: false,
                chatRef: card,
                bodyRoot: null as HTMLElement | null,
            });
            allow(["www.youtube.com"]);
            mounted.push(mount(ChatBody, { target, props }));
            await until(() => sources(target).length === 2);
            expect(sources(target)).toEqual([CLOSED, "/own.webp"]);
            // `Chat` has the element only after its body mounted.
            props.bodyRoot = target;
            flushSync();
            expect(sources(target)).toEqual([frame, "/own.webp"]);
            // This changes the shown HTML before the next render settles.
            settings.ui.hideAllImages = true;
            flushSync();
            expect(sources(target)).toEqual([frame, "/none.webp"]);
            props.msgDisplay = "gone";
            await until(() => target.textContent!.trim() === "gone");
            expect(sources(target)).toEqual([]);
        } finally {
            settings.ui.hideAllImages = false;
            browserSettings.disableIframePageLoading = false;
        }
    });

    it("opens a shared sheet as text for its card", async () => {
        const text = styled(`.probe{background:url(${author}/bg.png)}`, "shared");
        await row(text);
        expect(sheets()[0]).toContain(`url("${CLOSED}`);
        expect(asked()).toEqual(["author.example"]);
        allow(["author.example"]);
        flushSync();
        await Promise.resolve();
        expect(sheets()).toEqual([`.chattext .x-risu-probe{background:url("${author}/bg.png");}`]);
        expect(asked()).toEqual([]);
    });

    it("does not render rows without such media again for an answer, and leaves their HTML as it was", async () => {
        const plain = await row(`Own <img src="/api/asset/6162"> <a href="${author}/">link</a>`);
        const closed = await row(`Other <img src="${author}/a.png">`);
        const [own, held] = [plain, closed].map(({ target }) => target.querySelector("img"));
        expect(plain.target.innerHTML).toContain('src="/api/asset/6162"');
        allow(["b.example"]);
        flushSync();
        expect(plain.target.querySelector("img")).toBe(own);
        expect(closed.target.querySelector("img")).not.toBe(held);
    });

    it("loads media of a server approved for style sheets without a question, until it is removed", async () => {
        const { sources } = await row(`<img src="${author}/approved.png">`);
        allowCssImportHost("author.example");
        flushSync();
        expect(sources()).toEqual([`${author}/approved.png`]);
        expect(asked()).toEqual([]);
        removeCssImportHost("author.example");
        flushSync();
        expect(sources()).toEqual([CLOSED]);
    });

    it.each([
        ["formatted HTML", {}],
        ["Markdown output", { legacyTranslation: true }],
        ["the text itself", { translateBeforeHTMLFormatting: true, translatorType: "llm" as const }],
    ])("sends a translator %s with the addresses, and closes what it answers", async (_, options) => {
        const { translatorType } = settings.memoryTranslateMedia;
        Object.assign(settings.memoryTranslateMedia, options);
        try {
            const msgDisplay = `Paid <img src="${author}/paid.png">`;
            // The tab already keeps the closed body of the original.
            expect((await row(msgDisplay)).sources()).toEqual([CLOSED]);
            expect(translateHTML).not.toHaveBeenCalled();
            const target = document.createElement("div");
            const props = { role: "char", translating: false, retranslate: false, chatRef: card, bodyRoot: target };
            mounted.push(
                mount(ChatBody, { target, props: { ...props, msgDisplay, translated: true, autoTranslate: true } }),
            );
            for (let round = 0; round < 5; round++) {
                flushSync();
                await vi.advanceTimersByTimeAsync(100);
            }
            const sent = vi.mocked(translateHTML).mock.calls.map(([html]) => html);
            expect(sent).toHaveLength(1);
            expect(sent[0]).toContain(`<img src="${author}/paid.png"`);
            expect(sent[0]).not.toContain("held");
            expect(sources(target)).toEqual([CLOSED]);
        } finally {
            settings.memoryTranslateMedia.translatorType = translatorType;
        }
    });
});
