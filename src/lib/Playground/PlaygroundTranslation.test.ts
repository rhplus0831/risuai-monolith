import { flushSync, mount, unmount } from "svelte";
import { expect, it, onTestFinished, vi } from "vitest";
import { globalFetch } from "src/ts/globalApi.svelte";
import { installFlatDatabase } from "src/ts/storage/tests/installFlatDatabase";
import PlaygroundTranslation from "./PlaygroundTranslation.svelte";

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

function chooseLanguage(select: HTMLSelectElement, code: string) {
    select.value = code;
    // Svelte reads :checked on change. happy-dom does not match it for selected options.
    const query = select.querySelector.bind(select);
    const selected = vi
        .spyOn(select, "querySelector")
        .mockImplementation((selector) =>
            selector === ":checked" ? select.options[select.selectedIndex] : query(selector),
        );
    select.dispatchEvent(new Event("change", { bubbles: true }));
    selected.mockRestore();
}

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
        chooseLanguage(source, "fr");
        chooseLanguage(output, "ko");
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
