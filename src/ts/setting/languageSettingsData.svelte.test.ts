import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SettingContext } from "./types";

const mocks = vi.hoisted(() => ({
    alertNormal: vi.fn(),
    alertSelect: vi.fn<() => Promise<string>>(),
    downloadFile: vi.fn(),
    changeLanguage: vi.fn<(typeof import("src/lang"))["changeLanguage"]>(),
    language: { marker: "current" } as Record<string, unknown>,
}));

vi.mock("../alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({
        alertNormal: mocks.alertNormal,
        alertSelect: mocks.alertSelect,
    }),
);
vi.mock("../globalApi.svelte", async () =>
    (await import("src/ts/tests/globalApiMock")).createGlobalApiMock({
        downloadFile: mocks.downloadFile,
    }),
);
vi.mock("src/lang", () => ({
    changeLanguage: mocks.changeLanguage,
    get language() {
        return mocks.language;
    },
}));

import { languageChinese } from "src/lang/cn";
import { languageGerman } from "src/lang/de";
import { languageEnglish } from "src/lang/en";
import { languageSpanish } from "src/lang/es";
import { languageVietnamese } from "src/lang/vi";
import { languageChineseTraditional } from "src/lang/zh-Hant";
import { langState, languageSettingsItems } from "./languageSettingsData.svelte";
import { getSettingValue, setSettingValue } from "./utils";

const uiLanguageItem = languageSettingsItems.find((item) => item.id === "lang.uiLanguage")!;

function makeContext(initialLanguage = "ko"): SettingContext {
    return {
        settings: { ui: { language: initialLanguage } },
    } as unknown as SettingContext;
}

function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((res) => {
        resolve = res;
    });
    return { promise, resolve };
}

beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    langState.changed = false;
    mocks.changeLanguage.mockImplementation(async (lang) => {
        mocks.language = { locale: lang };
    });
});

afterEach(() => {
    vi.useRealTimers();
});

describe("languageSettingsData translang selector", () => {
    it.each(["", "2", "-1", "0junk", "1junk"] as const)(
        "cancels first translang prompt on %j with zero writes, downloads, or locale changes",
        async (answer) => {
            const ctx = makeContext("ko");
            const first = deferred<string>();
            mocks.alertSelect.mockReturnValueOnce(first.promise);

            setSettingValue(uiLanguageItem, "translang", ctx);
            expect(ctx.settings.ui.language).toBe("ko");
            expect(getSettingValue(uiLanguageItem, ctx)).toBe("translang");

            first.resolve(answer);
            await vi.runAllTimersAsync();

            expect(ctx.settings.ui.language).toBe("ko");
            expect(getSettingValue(uiLanguageItem, ctx)).toBe("ko");
            expect(mocks.downloadFile).not.toHaveBeenCalled();
            expect(mocks.changeLanguage).not.toHaveBeenCalled();
            expect(mocks.alertNormal).not.toHaveBeenCalled();
            expect(langState.changed).toBe(false);
        },
    );

    it.each(["", "5", "-1", "0junk", "1junk"] as const)(
        "cancels second translang prompt on %j with zero writes, downloads, or locale changes",
        async (answer) => {
            const ctx = makeContext("de");
            mocks.alertSelect.mockResolvedValueOnce("0").mockResolvedValueOnce(answer);

            setSettingValue(uiLanguageItem, "translang", ctx);
            expect(ctx.settings.ui.language).toBe("de");
            await vi.runAllTimersAsync();

            expect(ctx.settings.ui.language).toBe("de");
            expect(getSettingValue(uiLanguageItem, ctx)).toBe("de");
            expect(mocks.downloadFile).not.toHaveBeenCalled();
            expect(mocks.changeLanguage).not.toHaveBeenCalled();
            expect(mocks.alertNormal).not.toHaveBeenCalled();
            expect(langState.changed).toBe(false);
        },
    );

    it("exports an existing locale or English on exact choices without ever storing translang", async () => {
        const ctx = makeContext("es");
        const first = deferred<string>();
        const second = deferred<string>();
        const load = deferred<void>();
        mocks.alertSelect.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
        mocks.changeLanguage.mockImplementationOnce(async (lang) => {
            await load.promise;
            mocks.language = { locale: lang };
        });

        setSettingValue(uiLanguageItem, "translang", ctx);
        expect(ctx.settings.ui.language).toBe("es");

        first.resolve("0");
        await Promise.resolve();
        expect(ctx.settings.ui.language).toBe("es");

        second.resolve("1"); // "ko"
        await vi.runAllTimersAsync();
        expect(mocks.changeLanguage).toHaveBeenCalledExactlyOnceWith("ko");
        expect(ctx.settings.ui.language).toBe("es");
        expect(mocks.downloadFile).not.toHaveBeenCalled();

        load.resolve();
        await vi.runAllTimersAsync();

        expect(ctx.settings.ui.language).toBe("en");
        expect(getSettingValue(uiLanguageItem, ctx)).toBe("en");
        expect(mocks.changeLanguage.mock.calls).toEqual([["ko"], ["en"]]);
        expect(mocks.downloadFile).toHaveBeenCalledOnce();
        const [filename, bytes] = mocks.downloadFile.mock.calls[0] as [string, Uint8Array];
        expect(filename).toBe("lang.json");
        expect(JSON.parse(new TextDecoder().decode(bytes))).toEqual({ locale: "ko" });
        expect(mocks.alertNormal).toHaveBeenCalledOnce();
        expect(langState.changed).toBe(true);

        vi.clearAllMocks();
        langState.changed = false;
        mocks.alertSelect.mockResolvedValueOnce("1");
        setSettingValue(uiLanguageItem, "translang", ctx);
        await vi.runAllTimersAsync();

        expect(ctx.settings.ui.language).toBe("en");
        expect(mocks.changeLanguage.mock.calls).toEqual([["en"]]);
        expect(mocks.downloadFile).toHaveBeenCalledOnce();
        const [, englishBytes] = mocks.downloadFile.mock.calls[0] as [string, Uint8Array];
        expect(JSON.parse(new TextDecoder().decode(englishBytes))).toEqual(JSON.parse(JSON.stringify(languageEnglish)));
        expect(mocks.alertNormal).toHaveBeenCalledOnce();
        expect(langState.changed).toBe(true);
    });

    it("fences a delayed translang completion against a newer language selection", async () => {
        const ctx = makeContext("ko");
        const pending = deferred<string>();
        mocks.alertSelect.mockReturnValueOnce(pending.promise);

        setSettingValue(uiLanguageItem, "translang", ctx);
        expect(ctx.settings.ui.language).toBe("ko");

        setSettingValue(uiLanguageItem, "es", ctx);
        expect(ctx.settings.ui.language).toBe("es");
        await vi.runAllTimersAsync();
        expect(mocks.changeLanguage).toHaveBeenCalledExactlyOnceWith("es");
        expect(langState.changed).toBe(true);

        vi.clearAllMocks();
        pending.resolve("1");
        await vi.runAllTimersAsync();

        expect(ctx.settings.ui.language).toBe("es");
        expect(mocks.downloadFile).not.toHaveBeenCalled();
        expect(mocks.changeLanguage).not.toHaveBeenCalled();
        expect(mocks.alertNormal).not.toHaveBeenCalled();
    });

    it("discards an export whose locale load is superseded by a newer language choice", async () => {
        const ctx = makeContext("de");
        const load = deferred<void>();
        mocks.alertSelect.mockResolvedValueOnce("0").mockResolvedValueOnce("1");
        mocks.changeLanguage.mockReturnValueOnce(load.promise);

        setSettingValue(uiLanguageItem, "translang", ctx);
        await vi.runAllTimersAsync();
        expect(mocks.changeLanguage).toHaveBeenCalledExactlyOnceWith("ko");
        expect(ctx.settings.ui.language).toBe("de");

        setSettingValue(uiLanguageItem, "es", ctx);
        await vi.runAllTimersAsync();
        load.resolve();
        await vi.runAllTimersAsync();

        expect(ctx.settings.ui.language).toBe("es");
        expect(mocks.changeLanguage.mock.calls).toEqual([["ko"], ["es"]]);
        expect(mocks.downloadFile).not.toHaveBeenCalled();
    });
});

describe("UI language changes", () => {
    it.each([false, true])(
        "marks the language changed only after the latest load settles (superseded: %s)",
        async (superseded) => {
            const ctx = makeContext("en");
            const korean = deferred<void>();
            const spanish = deferred<void>();
            mocks.changeLanguage.mockReturnValueOnce(korean.promise);

            setSettingValue(uiLanguageItem, "ko", ctx);
            await vi.runAllTimersAsync();
            expect(mocks.changeLanguage).toHaveBeenCalledExactlyOnceWith("ko");
            expect(langState.changed).toBe(false);

            if (superseded) {
                mocks.changeLanguage.mockReturnValueOnce(spanish.promise);
                setSettingValue(uiLanguageItem, "es", ctx);
                await vi.runAllTimersAsync();
                expect(mocks.changeLanguage).toHaveBeenLastCalledWith("es");
            }
            korean.resolve();
            await vi.runAllTimersAsync();
            expect(langState.changed).toBe(!superseded);

            if (superseded) {
                spanish.resolve();
                await vi.runAllTimersAsync();
                expect(langState.changed).toBe(true);
            }
        },
    );
});

describe("Vietnamese inlay asset counts", () => {
    it.each(["inlayDeleteMultipleConfirm", "inlayTotalAssets"] as const)("%s shows the bare number", (key) => {
        const text = languageVietnamese.playground[key];
        expect(text).toContain("{count}");
        // `PlaygroundInlayExplorer.svelte` fills the count this way.
        expect(text.replace("{count}", "3")).not.toMatch(/[${}]/);
    });
});

// Users copy these tokens from the help into a prompt or a card, where a misspelled one does nothing.
describe("tokens in translated help texts", () => {
    const tokens = (text: string) => [...new Set(text.match(/\{\{.+?\}\}/g) ?? [])].sort();

    it.each([
        ["de", languageGerman],
        ["es", languageSpanish],
        ["vi", languageVietnamese],
    ] as const)("%s names the translator prompt's content slot", (_code, locale) => {
        expect(languageEnglish.help.translatorPrompt).toContain("{{slot::content}}");
        expect(locale.help.translatorPrompt).toContain("{{slot::content}}");
    });

    it("es shows the example messages with the tokens English uses", () => {
        expect(tokens(languageSpanish.help.exampleMessage)).toEqual(["{{char}}", "{{user}}"]);
        expect(tokens(languageEnglish.help.exampleMessage)).toEqual(["{{char}}", "{{user}}"]);
    });

    it.each([
        ["cn", languageChinese],
        ["de", languageGerman],
        ["es", languageSpanish],
        ["vi", languageVietnamese],
        ["zh-Hant", languageChineseTraditional],
    ] as const)("%s closes the background HTML's audio token", (_code, locale) => {
        const audio = tokens(locale.help.backgroundHTML).filter((token) => token.startsWith("{{audio"));
        expect(audio).toEqual([expect.stringMatching(/^\{\{audio::<[^<>{}]+>\}\}$/)]);
    });

    it.each([
        ["de", languageGerman],
        ["vi", languageVietnamese],
    ] as const)("%s names the image prompt's slot without broken emphasis", (_code, locale) => {
        expect(tokens(locale.help.imggen)).toEqual(tokens(languageEnglish.help.imggen));
        expect(tokens(locale.help.imggen)).toEqual(["{{slot}}"]);
        expect(locale.help.imggen).not.toContain("***");
    });
});
