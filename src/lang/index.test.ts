import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { safeStructuredClone } from "../ts/polyfill";

const korean = { languageKorean: { settings: "설정" } };
const german = { languageGerman: { settings: "Einstellungen" } };

function holdLocale<T>() {
    let start!: () => void;
    let resolve!: (value: T) => void;
    let reject!: (error: Error) => void;
    const started = new Promise<void>((done) => (start = done));
    const load = new Promise<T>((done, fail) => {
        resolve = done;
        reject = fail;
    });
    return {
        started,
        resolve,
        reject,
        factory: () => {
            start();
            return load;
        },
    };
}

beforeEach(() => {
    vi.resetModules();
    // Use the app's function-preserving clone in place of Vitest's JSON clone.
    vi.stubGlobal("safeStructuredClone", safeStructuredClone);
    vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
    for (const code of ["cn", "de", "es", "ko", "vi", "zh-Hant"]) vi.doUnmock(`./${code}`);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

it("keeps German when an older Korean load completes after it", async () => {
    const ko = holdLocale<typeof korean>();
    const de = holdLocale<typeof german>();
    vi.doMock("./ko", ko.factory);
    vi.doMock("./de", de.factory);
    const locale = await import("./index");

    const older = locale.changeLanguage("ko");
    const newer = locale.changeLanguage("de");
    await Promise.all([ko.started, de.started]);
    de.resolve(german);
    await newer;
    expect(locale.language.settings).toBe("Einstellungen");

    ko.resolve(korean);
    await older;
    expect(locale.language.settings).toBe("Einstellungen");
});

it("shares one Korean locale load between concurrent selections", async () => {
    // Vitest can share the module factory itself. Count catalog accesses to observe each loader.
    const catalog = { settings: "Korean test catalog" };
    const readCatalog = vi.fn(() => catalog);
    const ko = holdLocale<typeof korean>();
    const loadKorean = vi.fn(ko.factory);
    vi.doMock("./ko", () => loadKorean());
    const locale = await import("./index");

    const older = locale.changeLanguage("ko");
    const newer = locale.changeLanguage("ko");
    await ko.started;
    ko.resolve(Object.defineProperty({}, "languageKorean", { get: readCatalog }) as typeof korean);
    await Promise.all([older, newer]);

    expect(loadKorean).toHaveBeenCalledOnce();
    expect(readCatalog).toHaveBeenCalledOnce();
    expect(locale.language.settings).toBe(catalog.settings);
});

it("falls back to English on the latest failed load and retries Korean", async () => {
    vi.doMock("./de", () => german);
    const ko = holdLocale<typeof korean>();
    vi.doMock("./ko", ko.factory);
    const locale = await import("./index");
    const { languageEnglish } = await import("./en");
    await locale.changeLanguage("de");
    expect(locale.language.settings).toBe("Einstellungen");

    const pending = locale.changeLanguage("ko");
    await ko.started;
    ko.reject(new Error("Korean import failed"));
    await expect(pending).resolves.toBeUndefined();
    expect(locale.language).toBe(languageEnglish);

    // Make the module available again without resetting the locale module's own cache.
    vi.doUnmock("./ko");
    vi.doMock("./ko", () => korean);
    await locale.changeLanguage("ko");
    expect(locale.language.settings).toBe("설정");
});

it("keeps German when an older Korean import rejects", async () => {
    const ko = holdLocale<typeof korean>();
    vi.doMock("./ko", ko.factory);
    vi.doMock("./de", () => german);
    const locale = await import("./index");

    const older = locale.changeLanguage("ko");
    await ko.started;
    await locale.changeLanguage("de");
    ko.reject(new Error("Korean import failed"));
    await expect(older).resolves.toBeUndefined();
    expect(locale.language.settings).toBe("Einstellungen");
});

it.each(["en", "unknown"])("selects English synchronously for %j without loading a locale", async (code) => {
    const ko = holdLocale<typeof korean>();
    const loadKorean = vi.fn(ko.factory);
    const loadGerman = vi.fn(() => german);
    const unexpectedLoad = vi.fn(() => ({}));
    for (const foreign of ["cn", "es", "vi", "zh-Hant"]) vi.doMock(`./${foreign}`, unexpectedLoad);
    vi.doMock("./ko", () => loadKorean());
    vi.doMock("./de", loadGerman);
    const locale = await import("./index");
    const { languageEnglish } = await import("./en");

    const initial = locale.changeLanguage(code);
    expect(locale.language).toBe(languageEnglish);
    await initial;
    await vi.dynamicImportSettled();
    expect(loadKorean).not.toHaveBeenCalled();
    expect(loadGerman).not.toHaveBeenCalled();
    expect(unexpectedLoad).not.toHaveBeenCalled();

    await locale.changeLanguage("de");
    const older = locale.changeLanguage("ko");
    await ko.started;
    const latest = locale.changeLanguage(code);
    expect(locale.language).toBe(languageEnglish);
    ko.resolve(korean);
    await Promise.all([older, latest]);
    expect(locale.language).toBe(languageEnglish);
    expect(loadKorean).toHaveBeenCalledOnce();
    expect(loadGerman).toHaveBeenCalledOnce();
    expect(unexpectedLoad).not.toHaveBeenCalled();
});

it("keeps callable English entries alongside foreign overrides", async () => {
    vi.doMock("./ko", () => ({ languageKorean: { chatStatus: { unseen: () => "읽지 않음" } } }));
    const locale = await import("./index");
    const { languageEnglish } = await import("./en");
    await locale.changeLanguage("ko");

    expect(locale.language.chatStatus.unseen("Chat")).toBe("읽지 않음");
    expect(locale.language.chatStatus.recovery).toBe(languageEnglish.chatStatus.recovery);
    expect(locale.language.chatStatus.recovery("Chat")).toContain("Chat");
    expect(languageEnglish.chatStatus.unseen("Chat")).toContain("Chat");
});
