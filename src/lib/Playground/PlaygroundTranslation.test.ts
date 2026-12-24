import { flushSync, mount, tick, unmount } from "svelte";
import { expect, it, onTestFinished, vi } from "vitest";
import { language } from "src/lang";
import { changeSelect } from "src/lib/UI/tests/changeSelect";
import { alertConfirm, alertError, alertNormal } from "src/ts/alert";
import { globalFetch } from "src/ts/globalApi.svelte";
import { installFlatDatabase } from "src/ts/storage/tests/installFlatDatabase";
import { clearLLMCache } from "src/ts/translator/translator";
import PlaygroundTranslation from "./PlaygroundTranslation.svelte";

vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());
vi.mock("src/ts/translator/translator", async (importOriginal) => ({
    ...(await importOriginal<typeof import("src/ts/translator/translator")>()),
    clearLLMCache: vi.fn(async () => {}),
}));
vi.mock("src/ts/globalApi.svelte", async () =>
    (await import("src/ts/tests/globalApiMock")).createGlobalApiMock({
        getLanguageCodes: () => [
            { code: "en", name: "English" },
            { code: "fr", name: "French" },
            { code: "ko", name: "Korean" },
        ],
    }),
);
vi.mock("src/ts/process/request/request", async () =>
    (await import("src/ts/process/request/tests/requestMock")).createRequestMock(),
);

it.each([
    { mode: "single", lines: ["Bonjour"], translated: ["안녕하세요"] },
    { mode: "bulk", lines: ["Bonjour", "Merci"], translated: ["안녕하세요", "감사합니다"] },
])(
    "translates $mode input from the selected source into the selected output language",
    async ({ mode, lines, translated }) => {
        vi.useFakeTimers();
        vi.mocked(globalFetch).mockReset();
        for (const data of translated) {
            vi.mocked(globalFetch).mockResolvedValueOnce({ ok: true, status: 200, data: { data }, headers: {} });
        }
        installFlatDatabase({
            characters: [],
            translatorType: "deeplX",
            noWaitForTranslate: true,
            deeplXOptions: { url: "https://deeplx.test" },
        });
        const target = document.body.appendChild(document.createElement("div"));
        const component = mount(PlaygroundTranslation, { target });
        onTestFinished(async () => {
            await unmount(component);
            target.remove();
            vi.useRealTimers();
        });
        flushSync();
        const [source, output] = target.querySelectorAll("select");
        changeSelect(source, "fr");
        changeSelect(output, "ko");
        const [input, result] = target.querySelectorAll("textarea");
        input.value = lines.join("\n\n");
        input.dispatchEvent(new Event("input", { bubbles: true }));
        if (mode === "bulk") target.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
        flushSync();
        const translate = [...target.querySelectorAll("button")].find(
            (button) => button.textContent?.trim() === "Translate",
        );
        translate!.click();
        await vi.advanceTimersByTimeAsync(0);
        flushSync();

        expect(vi.mocked(globalFetch).mock.calls.map(([, options]) => options?.body)).toEqual(
            lines.map((text) => ({ text, source_lang: "FR", target_lang: "KO" })),
        );
        expect(result.value).toBe(translated.join("\n\n"));
    },
);

it.each([
    { result: "clears nothing", confirmed: false, failure: undefined, normal: [], error: [] },
    {
        result: "reports success",
        confirmed: true,
        failure: undefined,
        normal: [[language.clearTranslationCacheSuccess]],
        error: [],
    },
    {
        result: "reports the failure",
        confirmed: true,
        failure: "Storage is full",
        normal: [],
        error: [["Storage is full"]],
    },
])("asks before Clear Cache and $result (answer: $confirmed)", async ({ confirmed, failure, normal, error }) => {
    vi.clearAllMocks();
    if (failure) vi.mocked(clearLLMCache).mockRejectedValueOnce(new Error(failure));
    let answer!: (confirmed: boolean) => void;
    vi.mocked(alertConfirm).mockReturnValue(new Promise((resolve) => (answer = resolve)));
    installFlatDatabase({ characters: [] });
    const target = document.body.appendChild(document.createElement("div"));
    const component = mount(PlaygroundTranslation, { target });
    onTestFinished(async () => {
        await unmount(component);
        target.remove();
    });
    flushSync();
    [...target.querySelectorAll("button")].find((button) => button.textContent?.trim() === "Clear Cache")!.click();
    expect(clearLLMCache).not.toHaveBeenCalled();
    expect(alertConfirm).toHaveBeenCalledExactlyOnceWith(language.clearTranslationCacheConfirm);
    answer(confirmed);
    for (let i = 0; i < 4; i++) await tick();
    expect(clearLLMCache).toHaveBeenCalledTimes(confirmed ? 1 : 0);
    expect(vi.mocked(alertNormal).mock.calls).toEqual(normal);
    expect(vi.mocked(alertError).mock.calls).toEqual(error);
});
