// @vitest-environment happy-dom

import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHypaV3Preset } from "../../../../shared/hypaV3Presets.ts";

// The ratio-mode estimate of the room the max context leaves for the memory. The settings open from
// the home screen too, where no character is selected: the estimate then counts no character tokens
// and the global lore budget, instead of failing (`getCharToken` without a character throws, which
// showed the error line on every visit from home).

vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());
vi.mock("src/ts/tokenizer", async (importOriginal) => ({
    ...(await importOriginal<typeof import("src/ts/tokenizer")>()),
    tokenizeAccurate: vi.fn(async () => 100),
    getCharToken: vi.fn(async () => ({ persistant: 40, dynamic: 10 })),
}));

import { language } from "src/lang";
import { selectCharacter } from "src/ts/storage/selection.svelte";
import { applyServerGeneration, endServerJob, initializeChats } from "src/ts/storage/chatStore.svelte";
import { effectiveCharacter } from "src/ts/storage/characterVersions.svelte";
import { activeMainProfile, activePreset, settings } from "src/ts/storage/settingsViews.svelte";
import { installFlatDatabaseWithChats } from "src/ts/storage/tests/installFlatDatabase";
import { getCharToken, tokenCountInput, tokenizeAccurate } from "src/ts/tokenizer";
import MemorySettings from "./MemorySettings.svelte";

const mounted: ReturnType<typeof mount>[] = [];
const strings = () => language.hypaV3Settings;
const text = (target: HTMLElement) => target.textContent ?? "";

function render(
    characters: object[],
    template: object = {
        promptTemplate: [{ type: "plain", type2: "normal", role: "system", text: "Template" }],
    },
) {
    const preset = createHypaV3Preset("Selected", { budgetMode: "ratio" });
    installFlatDatabaseWithChats({
        characters,
        hypaV3: true,
        hypav2: false,
        hanuraiEnable: false,
        supaModelType: "none",
        useLegacyGUI: false,
        hypaV3Presets: [preset],
        hypaV3PresetId: preset.id,
        aiModel: "gpt-4o",
        subModel: "gpt-4o-mini",
        maxContext: 1000,
        maxResponse: 100,
        ...template,
        loreBookToken: 800,
    } as any);
    const target = document.createElement("div");
    document.body.appendChild(target);
    return target;
}

function open(target: HTMLElement) {
    mounted.push(mount(MemorySettings, { target }));
    flushSync();
}

/** The estimate once its `{#await}` settled: the disabled number input right after its label. */
async function estimate(target: HTMLElement) {
    await vi.advanceTimersByTimeAsync(0);
    flushSync();
    expect(text(target).includes(strings().maxMemoryTokensRatioError)).toBe(false);
    const label = [...target.querySelectorAll("span")].find(
        (span) => span.textContent === strings().maxMemoryTokensRatioLabel,
    )!;
    return (label.nextElementSibling as HTMLInputElement).value;
}

beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(getCharToken).mockReset();
});

afterEach(() => {
    for (const instance of mounted.splice(0)) {
        unmount(instance);
    }
    document.body.innerHTML = "";
    vi.useRealTimers();
});

describe("the HypaV3 max memory estimate", () => {
    it.each([undefined, null])("counts zero template tokens and leaves the template %s", async (value) => {
        const target = render([], value === undefined ? {} : { promptTemplate: value });
        open(target);
        expect(await estimate(target)).toBe("0.7");
        expect(activePreset.promptTemplate).toBe(value);
    });

    it("counts no character tokens when no character is selected, instead of showing the error", async () => {
        const target = render([]);
        open(target);
        // (1000 − (100 template + 0 character + 0 lore + 3 × 100 replies)) / 1000.
        expect(await estimate(target)).toBe("0.6");
        expect(getCharToken).not.toHaveBeenCalled();
    });

    it("refreshes a last-message estimate after streaming and when the context changes", async () => {
        const ref = { chaId: "stream", chatId: "chat" };
        const message = [{ role: "char", chatId: "reply", data: "" }];
        const target = render(
            [
                {
                    chaId: ref.chaId,
                    type: "character",
                    name: "C",
                    chatPage: 0,
                    chats: [{ id: ref.chatId, name: "K", note: "", localLore: [], message }],
                },
            ],
            { promptTemplate: [{ type: "plain", type2: "normal", role: "system", text: "{{lastmessage}}" }] },
        );
        initializeChats();
        selectCharacter(ref.chaId);
        const counted: string[] = [];
        vi.mocked(tokenizeAccurate).mockImplementation(async (text) => {
            const input = tokenCountInput(text);
            if ("error" in input) throw input.error;
            counted.push(input.expanded);
            return input.expanded.length * 10;
        });
        const stream = (seq: number, generationId = "generation") =>
            applyServerGeneration(ref, {
                jobId: "job",
                messageId: "reply",
                generationId,
                text: "x".repeat(seq),
                seq,
            });
        try {
            stream(1);
            open(target);
            expect(await estimate(target)).toBe("0.64");
            for (let seq = 2; seq <= 5; seq++) {
                stream(seq);
                vi.advanceTimersToNextFrame();
                flushSync();
                await vi.advanceTimersByTimeAsync(0);
            }
            endServerJob("job");
            flushSync();
            expect(await estimate(target)).toBe("0.6");
            expect(counted).toEqual(["x", "xxxxx"]);
            expect(getCharToken).toHaveBeenCalledTimes(2);

            activeMainProfile.maxContext = 2000;
            flushSync();
            expect(await estimate(target)).toBe("0.8");

            // A template edit must still invalidate the estimate during another stream.
            expect(stream(5, "second-generation")).toBe(true);
            flushSync();
            await estimate(target);
            const item = activePreset.promptTemplate[0];
            if (item.type === "plain") item.text = "new";
            flushSync();
            expect(await estimate(target)).toBe("0.81");
        } finally {
            endServerJob("job");
            vi.mocked(tokenizeAccurate).mockReset();
        }
    });

    it.each([
        { source: "character", loreSettings: { tokenBudget: 500 }, expected: "0.53" },
        { source: "global", loreSettings: undefined, expected: "0.38" },
    ])("caps lore tokens at the $source budget", async ({ source, loreSettings, expected }) => {
        const target = render([
            {
                chaId: "c",
                type: "character",
                name: "C",
                chatPage: 0,
                loreSettings,
                chats: [
                    {
                        id: "k",
                        name: "K",
                        note: "",
                        localLore: [],
                        message: [{ role: "char", chatId: "reply", data: "" }],
                    },
                ],
            },
        ]);
        initializeChats();
        selectCharacter("c");
        activeMainProfile.maxContext = 2000;
        vi.mocked(getCharToken).mockResolvedValueOnce({ persistant: 40, dynamic: 1000 });
        flushSync();
        open(target);
        // From 2,000 tokens reserve 100 for the template, 40 persistent, 500 or 800 lore and 300 for replies.
        expect(await estimate(target)).toBe(expected);
        const ref = { chaId: "c", chatId: "k" };
        expect(
            applyServerGeneration(ref, {
                jobId: "lore",
                messageId: "reply",
                generationId: `lore-${source}`,
                text: "",
                seq: 1,
            }),
        ).toBe(true);
        flushSync();
        await estimate(target);
        endServerJob("lore");
        flushSync();
        await estimate(target);
        expect(getCharToken).toHaveBeenCalledTimes(1);
        expect(vi.mocked(getCharToken).mock.calls[0][0]).toMatchObject({ chaId: "c" });
    });

    it.each([
        {
            source: "the character's lore budget",
            loreSettings: { tokenBudget: 500 },
            before: "0.53",
            edit: () => (effectiveCharacter()!.loreSettings!.tokenBudget = 800),
            after: "0.38",
        },
        {
            source: "the global lore budget",
            loreSettings: undefined,
            before: "0.38",
            edit: () => (settings.providers.loreBookToken = 500),
            after: "0.53",
        },
        {
            source: "the preset's maximum response",
            loreSettings: { tokenBudget: 500 },
            before: "0.53",
            edit: () => (activePreset.maxResponse = 200),
            after: "0.38",
        },
    ])("follows an edit of $source", async ({ loreSettings, before, edit, after }) => {
        const chats = [{ id: "k", name: "K", note: "", localLore: [], message: [] }];
        const target = render([{ chaId: "c", type: "character", name: "C", chatPage: 0, loreSettings, chats }]);
        initializeChats();
        selectCharacter("c");
        activeMainProfile.maxContext = 2000;
        vi.mocked(getCharToken).mockResolvedValue({ persistant: 40, dynamic: 1000 });
        open(target);
        // From 2,000 tokens reserve 100 for the template, 40 persistent, the lore budget and three replies.
        expect(await estimate(target)).toBe(before);
        edit();
        flushSync();
        expect(await estimate(target)).toBe(after);
    });

    it("is 0 for a negative max context", async () => {
        const target = render([]);
        activeMainProfile.maxContext = -100;
        open(target);
        expect(await estimate(target)).toBe("0");
    });
});
