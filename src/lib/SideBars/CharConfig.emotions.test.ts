// @vitest-environment happy-dom
import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

// The emotion image table on `CharConfig`'s view screen tab, mounted over the real records,
// selection, paging constant, `LazyFileSrc`, and `rmCharEmotion`. It pages like the additional-asset
// list, reads each preview only once its row nears the viewport, and renames and deletes by source
// index, replacing the frozen list whole; a pending input never writes another row or character.
// Unrelated panels, dialogs and file loading are doubled.

const holdFileSrc = vi.hoisted(() =>
    vi.fn<typeof import("src/ts/globalApi.svelte").holdFileSrc>((path) => ({
        src: Promise.resolve(`/file/${path}`),
        release: () => {},
    })),
);
vi.mock("src/ts/globalApi.svelte", async () =>
    (await import("src/ts/tests/globalApiMock")).createGlobalApiMock({
        holdFileSrc,
        getFileSrc: vi.fn(async () => ""),
    }),
);
vi.mock("src/ts/characters", async (importOriginal) => ({
    ...(await importOriginal<typeof import("src/ts/characters")>()),
    getCharImage: vi.fn(async () => ""),
}));
vi.mock("src/ts/tokenizer", async (importOriginal) => {
    const tokenizer = await importOriginal<typeof import("src/ts/tokenizer")>();
    return { ...tokenizer, tokenCountInput: vi.fn(tokenizer.tokenCountInput), countTokens: vi.fn(async () => 0) };
});
vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());
vi.mock("src/lib/SideBars/LoreBook/LoreBookSetting.svelte", () => ({ default: () => {} }));
vi.mock("src/lib/SideBars/Scripts/RegexList.svelte", () => ({ default: () => {} }));
vi.mock("src/lib/SideBars/Scripts/TriggerList.svelte", () => ({ default: () => {} }));
vi.mock("src/lib/SideBars/Toggles.svelte", () => ({ default: () => {} }));
// Empty unless a test edits the text areas themselves.
const { textArea } = vi.hoisted(() => ({ textArea: { real: false } }));
vi.mock("src/lib/UI/GUI/TextAreaInput.svelte", async (importOriginal) => {
    const { default: TextAreaInput } = await importOriginal<typeof import("src/lib/UI/GUI/TextAreaInput.svelte")>();
    return {
        default: (...args: Parameters<typeof TextAreaInput>) => (textArea.real ? TextAreaInput(...args) : undefined),
    };
});
vi.mock("src/lib/UI/GUI/MultiLangInput.svelte", () => ({ default: () => {} }));
// The additional-asset picker and the save queue are doubled: `picker` resolves the files the add
// button "picks", `savePickedFiles` names a key per file.
const { picker } = vi.hoisted(() => ({ picker: { current: async (): Promise<File[]> => [] } }));
vi.mock("src/ts/util", async (importOriginal) => ({
    ...(await importOriginal<typeof import("src/ts/util")>()),
    selectMultipleFileHandles: () => picker.current(),
}));
vi.mock("src/ts/storage/assetQueue", () => ({
    savePickedFiles: async (files: File[]) => files.map((file) => `key-${file.name}`),
}));

import CharConfig from "./CharConfig.svelte";
import { inlayScreenGenData } from "../../../shared/characters.ts";
import { greetingText } from "../../../shared/greetings.ts";
import { changeSelect } from "src/lib/UI/tests/changeSelect";
import { language } from "src/lang";
import { alertConfirm, alertError, alertNormal } from "src/ts/alert";
import { countTokens, tokenCountInput } from "src/ts/tokenizer";
import { setCurrentChatMeta } from "src/ts/storage/chatEdits";
import {
    assembleChats,
    chatList,
    currentChatRef,
    forgetCharacter,
    quarantineChat,
    replaceFeedLocks,
    seedChats,
    selectChat,
    selectedChat,
    takeChatWork,
} from "src/ts/storage/chatStore.svelte";
import { createBlankChar } from "src/ts/characters";
import { ASSET_LIST_PAGE } from "src/ts/util";
import { get } from "svelte/store";
import { CharConfigSubMenu, hypaV3ModalOpen } from "src/ts/stores.svelte";
import { activeMainProfile, settings } from "src/ts/storage/settingsViews.svelte";
import { characterList, selectedCharacter, type ClientCharacter } from "src/ts/storage/characterStore.svelte";
import type { loreBook } from "src/ts/storage/database.svelte";
import { selectCharacter } from "src/ts/storage/selection.svelte";
import {
    applyRawCharacter,
    isRecordWrapper,
    setCharacterWriteListener,
    setRecordWriteListener,
} from "src/ts/storage/records.svelte";
import { installFlatDatabaseWithChats } from "src/ts/storage/tests/installFlatDatabase";

type Emotion = [string, string];
type Asset = [string, string, string];

/** A stand-in observer the test drives: `intersect(n)` reports the first `n` observed rows as visible. */
class FakeObserver {
    static live: FakeObserver[] = [];
    observed: Element[] = [];
    constructor(private callback: IntersectionObserverCallback) {
        FakeObserver.live.push(this);
    }
    observe(element: Element) {
        this.observed.push(element);
    }
    disconnect() {
        FakeObserver.live = FakeObserver.live.filter((observer) => observer !== this);
    }
}

let target: HTMLDivElement;
let instance: ReturnType<typeof mount> | null = null;
const originalObserver = globalThis.IntersectionObserver;

const emotions = (prefix: string, count: number): Emotion[] =>
    Array.from({ length: count }, (_, i) => [`${prefix} ${i}`, `${prefix}/${i}.png`]);

function installCharacters(first: Emotion[], second: Emotion[], additionalAssets: Asset[] = []) {
    installFlatDatabaseWithChats({
        characters: [first, second].map((emotionImages, index) => ({
            chaId: `c${index + 1}`,
            type: "character",
            name: `C${index + 1}`,
            viewScreen: "emotion",
            emotionImages,
            additionalAssets: structuredClone(additionalAssets),
            chatPage: 0,
            chats: [{ id: `k${index + 1}`, name: "K", note: "", localLore: [], message: [] }],
        })),
    });
}

function record(chaId: string) {
    return characterList().find((entry) => entry?.chaId === chaId)! as unknown as {
        name: string;
        desc: string;
        firstMessage: string;
        license?: string;
        emotionImages: Emotion[];
        additionalAssets: Asset[];
    };
}

/** The selected character; every fixture here selects a character, never a group. */
function editedCharacter(): ClientCharacter {
    const selected = selectedCharacter();
    if (!selected || selected.type === "group") throw new Error("No character is selected");
    return selected;
}

function render() {
    instance = mount(CharConfig, { target });
    flushSync();
    CharConfigSubMenu.set(1);
    flushSync();
    button(language.viewScreen)!.click();
    flushSync();
}

function button(text: string) {
    return [...target.querySelectorAll("button")].find((node) => node.textContent.trim() === text);
}
function input(node: HTMLInputElement, value: string) {
    node.value = value;
    node.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
}
/** The emotion table's rows (its header row excluded), each with its name input, preview, and delete button. */
function rows() {
    const table = [...target.querySelectorAll("table")].find((node) =>
        node.querySelector("th")?.textContent.includes(language.image),
    )!;
    return [...table.querySelectorAll("tr")]
        .filter((row) => row.querySelector("input"))
        .map((row) => ({
            name: row.querySelector("input")!,
            src: row.querySelector("img")?.getAttribute("src") ?? null,
            remove: row.querySelector("button")!,
        }));
}
const names = () => rows().map((row) => row.name.value);
const settle = async () => {
    await Promise.resolve();
    await Promise.resolve();
    flushSync();
};
function intersect(count: number) {
    for (const observer of FakeObserver.live.slice(0, count)) {
        const entries = observer.observed.map((node) => ({ target: node, isIntersecting: true }));
        observer["callback"](entries as unknown as IntersectionObserverEntry[], observer as never);
    }
    flushSync();
}

beforeEach(() => {
    holdFileSrc.mockClear();
    FakeObserver.live = [];
    globalThis.IntersectionObserver = FakeObserver as unknown as typeof IntersectionObserver;
    setRecordWriteListener(() => {});
    setCharacterWriteListener({ character: () => {}, membership: () => {} });
    settings.ui.hideAllImages = false;
    settings.ui.useAdditionalAssetsPreview = false;
    target = document.createElement("div");
    document.body.append(target);
});
afterEach(async () => {
    if (instance) await unmount(instance);
    instance = null;
    target.remove();
    CharConfigSubMenu.set(0);
    globalThis.IntersectionObserver = originalObserver;
});

describe("CharConfig description token count", () => {
    const shownCount = () =>
        [...target.querySelectorAll("span")]
            .find((span) => span.textContent.trim().endsWith(` ${language.tokens}`))!
            .textContent.trim();
    const edit = (text: string) => {
        record("c1").desc = text;
        flushSync();
    };

    beforeEach(async () => {
        vi.useFakeTimers();
        vi.mocked(countTokens)
            .mockReset()
            .mockImplementation(async (text) => (text === "initial description" ? 17 : 0));
        installCharacters([], []);
        activeMainProfile.modelId = "gpt-3.5-turbo";
        record("c1").desc = "initial description";
        selectCharacter("c1");
        CharConfigSubMenu.set(0);
        instance = mount(CharConfig, { target });
        flushSync();
        await settle();
        vi.mocked(countTokens).mockClear();
        vi.mocked(alertError).mockClear();
    });
    afterEach(() => {
        vi.mocked(countTokens).mockReset().mockResolvedValue(0);
        vi.useRealTimers();
    });

    it("recounts the displayed description after a main model change without editing the text", async () => {
        expect(shownCount()).toBe(`17 ${language.tokens}`);
        vi.mocked(countTokens).mockImplementation(async (text) =>
            text === "initial description" ? (activeMainProfile.modelId === "gpt4om" ? 29 : 17) : 0,
        );

        activeMainProfile.modelId = "gpt4om";
        flushSync();
        await vi.advanceTimersByTimeAsync(400);
        flushSync();

        expect(shownCount()).toBe(`29 ${language.tokens}`);
        expect(record("c1").desc).toBe("initial description");
    });

    it("counts ten description edits once, 400 ms after the last edit, and displays the result", async () => {
        vi.mocked(countTokens).mockResolvedValue(42);
        for (let i = 1; i <= 10; i++) {
            edit(`description ${i}`);
            if (i < 10) await vi.advanceTimersByTimeAsync(20);
        }
        await vi.advanceTimersByTimeAsync(399);
        expect(countTokens).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        await settle();

        expect(countTokens).toHaveBeenCalledExactlyOnceWith("description 10", undefined, expect.any(AbortSignal));
        expect(shownCount()).toBe(`42 ${language.tokens}`);
    });

    it("silently keeps the previously displayed count when counting fails", async () => {
        expect(shownCount()).toBe(`17 ${language.tokens}`);
        vi.mocked(countTokens).mockRejectedValueOnce(new Error("count failed"));
        edit("failing description");
        await vi.advanceTimersByTimeAsync(400);
        await settle();

        expect(countTokens).toHaveBeenCalledExactlyOnceWith("failing description", undefined, expect.any(AbortSignal));
        expect(shownCount()).toBe(`17 ${language.tokens}`);
        expect(alertError).not.toHaveBeenCalled();
    });

    it("sends no pending description count after unmount", async () => {
        edit("pending description");
        await vi.advanceTimersByTimeAsync(399);
        expect(countTokens).not.toHaveBeenCalled();
        await unmount(instance!);
        instance = null;
        await vi.advanceTimersByTimeAsync(400);

        expect(countTokens).not.toHaveBeenCalled();
    });
});

describe("CharConfig tab token counts", () => {
    const desc = "Character description";
    const firstMessage = "First message";
    const note = "Local chat note";

    function mountOnAppearanceTab(license?: "private") {
        installFlatDatabaseWithChats({
            characters: [
                {
                    chaId: "c1",
                    type: "character",
                    name: "C1",
                    license,
                    desc,
                    firstMessage,
                    chats: [{ id: "k1", name: "K", note, localLore: [], message: [] }],
                },
            ],
        });
        selectCharacter("c1");
        CharConfigSubMenu.set(1);
        instance = mount(CharConfig, { target });
        flushSync();
    }

    beforeEach(() => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        vi.mocked(countTokens).mockClear();
        vi.mocked(tokenCountInput).mockClear();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it("counts all main-tab fields on entry and reuses the counts when the text is unchanged", async () => {
        mountOnAppearanceTab();
        await vi.runAllTimersAsync();
        expect(countTokens).not.toHaveBeenCalled();

        CharConfigSubMenu.set(0);
        flushSync();
        await settle();
        expect(
            vi
                .mocked(countTokens)
                .mock.calls.map(([text]) => text)
                .sort(),
        ).toEqual([desc, firstMessage, note].sort());

        CharConfigSubMenu.set(1);
        flushSync();
        CharConfigSubMenu.set(0);
        flushSync();
        await vi.runAllTimersAsync();
        expect(countTokens).toHaveBeenCalledTimes(3);
    });

    it("expands only the edited field and still follows CBS dependencies in unchanged text", async () => {
        mountOnAppearanceTab();
        const character = record("c1");
        character.firstMessage = "Hello {{char}}";
        CharConfigSubMenu.set(0);
        flushSync();
        await settle();
        const expand = vi.mocked(tokenCountInput).mockClear();
        for (let i = 1; i <= 10; i++) {
            character.desc = `{{char}} description ${i}`;
            flushSync();
        }
        expect(expand).toHaveBeenCalledTimes(10);

        expand.mockClear();
        setCurrentChatMeta({ note: "Updated note" });
        flushSync();
        expect(expand).toHaveBeenCalledExactlyOnceWith("Updated note");

        vi.mocked(countTokens).mockClear();
        character.name = "Renamed";
        flushSync();
        await vi.runAllTimersAsync();
        expect(
            vi
                .mocked(countTokens)
                .mock.calls.map(([text]) => text)
                .sort(),
        ).toEqual(["Hello Renamed", "Renamed description 10", "Updated note"]);
    });

    it("cancels pending card counts when the character becomes private", async () => {
        mountOnAppearanceTab();
        CharConfigSubMenu.set(0);
        flushSync();
        await settle();
        vi.mocked(countTokens).mockClear();
        const character = record("c1");
        character.desc = "New description";
        character.firstMessage = "New greeting";
        flushSync();
        character.license = "private";
        flushSync();
        await vi.runAllTimersAsync();
        expect(countTokens).not.toHaveBeenCalled();
    });

    it("counts only the local note on the forced main tab for a private character", async () => {
        mountOnAppearanceTab("private");
        await settle();

        expect(target.textContent).toContain(language.authorNote);
        expect(countTokens).toHaveBeenCalledExactlyOnceWith(note, undefined, expect.any(AbortSignal));
        expect(tokenCountInput).toHaveBeenCalledExactlyOnceWith(note);
    });
});

it("requests a thumbnail for the additional-asset image and holds the original audio and video", async () => {
    installCharacters(
        [],
        [],
        [
            ["Image", "assets/image.png", "png"],
            ["Video", "assets/video.mp4", "mp4"],
            ["Audio", "assets/audio.mp3", "mp3"],
        ],
    );
    settings.ui.useAdditionalAssetsPreview = true;
    selectCharacter("c1");
    CharConfigSubMenu.set(1);
    instance = mount(CharConfig, { target });
    flushSync();
    button(language.additionalAssets)!.click();
    flushSync();

    intersect(3);
    await settle();

    expect(
        Object.fromEntries(holdFileSrc.mock.calls.map(([path, options]) => [path, options?.thumbnailSize])),
    ).toStrictEqual({
        "assets/image.png": 256,
        "assets/video.mp4": undefined,
        "assets/audio.mp3": undefined,
    });
});

it("mounts without an error when the selected character's chat is not loaded", async () => {
    installFlatDatabaseWithChats({
        characters: [
            {
                chaId: "waiting",
                type: "character",
                name: "Waiting character",
                desc: "",
                firstMessage: "",
                chats: [{ id: "waiting-chat", name: "Waiting chat", note: "", message: [], localLore: [] }],
            },
        ],
    });
    selectCharacter("waiting");
    assembleChats(
        [{ chaId: "waiting" }],
        [{ characterId: "waiting", id: "waiting-chat", revision: "r1", name: "Waiting chat", fmIndex: -1 }],
        [{ characterId: "waiting", revision: "o1", ids: ["waiting-chat"] }],
    );
    expect(currentChatRef()).toEqual({ chaId: "waiting", chatId: "waiting-chat" });
    expect(selectedChat()).toBeNull();
    vi.mocked(alertError).mockClear();
    vi.mocked(countTokens).mockClear();

    instance = mount(CharConfig, { target });
    flushSync();
    await settle();

    expect([...target.querySelectorAll("input")].some((input) => input.value === "Waiting character")).toBe(true);
    expect(alertError).not.toHaveBeenCalled();
    // The real tokenizer rejects non-strings before it can load a tokenizer or count tokens.
    for (const [text] of vi.mocked(countTokens).mock.calls) {
        expect(text).toEqual(expect.any(String));
    }
});

it.each(["emotionImages", "additionalAssets"] as const)(
    "%s names keep focus and the caret on local renames, and blur on outside row replacement",
    (field) => {
        installCharacters(
            [
                ["apple", "p0"],
                ["banana", "p1"],
            ],
            [],
            [
                ["apple", "p0", "png"],
                ["banana", "p1", "png"],
            ],
        );
        selectCharacter("c1");
        if (field === "emotionImages") render();
        else {
            instance = mount(CharConfig, { target });
            flushSync();
            CharConfigSubMenu.set(1);
            flushSync();
            button(language.additionalAssets)!.click();
            flushSync();
        }
        const nameInputs = () =>
            field === "emotionImages"
                ? rows().map((row) => row.name)
                : [...target.querySelectorAll<HTMLInputElement>('table input[placeholder="..."]')];
        const name = nameInputs()[0];
        name.focus();
        name.setSelectionRange(2, 2);
        for (const [expected, caret] of [
            ["apXple", 3],
            ["apXYple", 4],
        ] as const) {
            name.value = expected;
            name.setSelectionRange(caret, caret);
            name.dispatchEvent(new Event("input", { bubbles: true }));
            flushSync();
            expect(nameInputs()[0]).toBe(name);
            expect(document.activeElement).toBe(name);
            expect([name.selectionStart, name.selectionEnd]).toEqual([caret, caret]);
            expect(record("c1")[field][0][0]).toBe(expected);
        }

        const renamed = JSON.parse(JSON.stringify(record("c1")));
        for (const replacement of [[...renamed[field]].reverse(), [renamed[field][0]]]) {
            const focused = nameInputs()[0];
            focused.focus();
            expect(document.activeElement).toBe(focused);
            applyRawCharacter("c1", { ...renamed, [field]: structuredClone(replacement) });
            flushSync();
            expect(document.activeElement).not.toBe(focused);
            expect(nameInputs().map((node) => node.value)).toEqual(replacement.map((row) => row[0]));
            expect(JSON.parse(JSON.stringify(record("c1")[field]))).toEqual(replacement);
        }
    },
);

describe("CharConfig emotion images", () => {
    it("pages rows by ASSET_LIST_PAGE with Load More and resets the page per character", () => {
        const first = emotions("joy", 2 * ASSET_LIST_PAGE + 5);
        const second = emotions("calm", ASSET_LIST_PAGE + 1);
        installCharacters(first, second);
        selectCharacter("c1");
        render();

        expect(names()).toEqual(first.slice(0, ASSET_LIST_PAGE).map((emotion) => emotion[0]));
        for (const count of [2 * ASSET_LIST_PAGE, first.length]) {
            button(language.loadMore)!.click();
            flushSync();
            expect(names()).toEqual(first.slice(0, count).map((emotion) => emotion[0]));
        }
        expect(button(language.loadMore)).toBeUndefined();

        selectCharacter("c2");
        flushSync();
        expect(names()).toEqual(second.slice(0, ASSET_LIST_PAGE).map((emotion) => emotion[0]));
        button(language.loadMore)!.click();
        flushSync();
        expect(names()).toEqual(second.map((emotion) => emotion[0]));
        expect(button(language.loadMore)).toBeUndefined();

        selectCharacter("c1");
        flushSync();
        expect(names()).toHaveLength(ASSET_LIST_PAGE);
        expect(button(language.loadMore)).toBeDefined();
    });

    it("requests 256-pixel thumbnails when emotion rows are seen, and shows the placeholder when images are hidden", async () => {
        installCharacters(emotions("joy", 2 * ASSET_LIST_PAGE), []);
        selectCharacter("c1");
        render();
        await settle();
        expect(holdFileSrc).not.toHaveBeenCalled();
        expect(rows().every((row) => row.src === null)).toBe(true);

        intersect(3);
        await settle();
        expect(holdFileSrc.mock.calls).toEqual([
            ["joy/0.png", { thumbnailSize: 256 }],
            ["joy/1.png", { thumbnailSize: 256 }],
            ["joy/2.png", { thumbnailSize: 256 }],
        ]);
        expect(
            rows()
                .map((row) => row.src)
                .slice(0, 4),
        ).toEqual(["/file/joy/0.png", "/file/joy/1.png", "/file/joy/2.png", null]);

        settings.ui.hideAllImages = true;
        flushSync();
        expect(rows().every((row) => row.src === "/none.webp")).toBe(true);
        expect(holdFileSrc).toHaveBeenCalledTimes(3);
    });

    it("renames and deletes the source entry by index on a later page", () => {
        const first = emotions("joy", ASSET_LIST_PAGE + 3);
        installCharacters(first, []);
        selectCharacter("c1");
        render();
        button(language.loadMore)!.click();
        flushSync();

        input(rows()[ASSET_LIST_PAGE].name, "renamed");
        const expected = first.map((emotion) => [...emotion]);
        expected[ASSET_LIST_PAGE][0] = "renamed";
        expect(record("c1").emotionImages.map((emotion) => [...emotion])).toEqual(expected);
        expect(names()[ASSET_LIST_PAGE]).toBe("renamed");

        rows()[ASSET_LIST_PAGE + 1].remove.click();
        flushSync();
        expected.splice(ASSET_LIST_PAGE + 1, 1);
        expect(record("c1").emotionImages.map((emotion) => [...emotion])).toEqual(expected);
        expect(names()).toEqual(expected.map((emotion) => emotion[0]));

        rows()[0].remove.click();
        flushSync();
        expected.splice(0, 1);
        expect(record("c1").emotionImages.map((emotion) => [...emotion])).toEqual(expected);
        expect(names()).toEqual(expected.map((emotion) => emotion[0]));
        expect(names()[ASSET_LIST_PAGE - 1]).toBe("renamed");
    });

    it("deletes while another row's input is pending, or the typed-into row itself, without a throw", async () => {
        // A row's input must not be read again past the shrunken list's end, or write another row,
        // once a delete in the same task moved or unmounted it.
        const first = emotions("joy", 5);
        installCharacters(first, []);
        selectCharacter("c1");
        render();
        const unhandled: unknown[] = [];
        const onRejection = (reason: unknown) => unhandled.push(reason);
        process.on("unhandledRejection", onRejection);
        try {
            // Typing into the last row, then deleting the first in the same task: the last row's
            // index is past the shrunken list's end.
            const last = rows()[4];
            last.name.focus();
            last.name.value = "last renamed";
            last.name.dispatchEvent(new Event("input", { bubbles: true }));
            rows()[0].remove.click();
            flushSync();
            await settle();
            await new Promise((resolve) => setTimeout(resolve, 0));
            const expected = first.map((emotion) => [...emotion]);
            expected[4][0] = "last renamed";
            expected.splice(0, 1);
            expect(record("c1").emotionImages.map((emotion) => [...emotion])).toEqual(expected);
            expect(names()).toEqual(expected.map((emotion) => emotion[0]));

            // Typing into a row and deleting that row in the same task unmounts the row typed into.
            const zero = rows()[0];
            zero.name.focus();
            zero.name.value = "gone";
            zero.name.dispatchEvent(new Event("input", { bubbles: true }));
            zero.remove.click();
            flushSync();
            await settle();
            await new Promise((resolve) => setTimeout(resolve, 0));
            expected.splice(0, 1);
            expect(record("c1").emotionImages.map((emotion) => [...emotion])).toEqual(expected);
            expect(names()).toEqual(expected.map((emotion) => emotion[0]));
        } finally {
            process.off("unhandledRejection", onRejection);
        }
        expect(unhandled).toEqual([]);
    });

    it("renames the entry a row was mounted for, not the next character's, across a character switch", async () => {
        const first = emotions("joy", 3);
        const second = emotions("calm", 3);
        installCharacters(first, second);
        selectCharacter("c1");
        render();

        const row = rows()[1];
        row.name.focus();
        row.name.value = "joy renamed";
        row.name.dispatchEvent(new Event("input", { bubbles: true }));
        selectCharacter("c2");
        flushSync();
        await settle();

        const expected = first.map((emotion) => [...emotion]);
        expected[1][0] = "joy renamed";
        expect(record("c1").emotionImages.map((emotion) => [...emotion])).toEqual(expected);
        expect(record("c2").emotionImages.map((emotion) => [...emotion])).toEqual(second);
        expect(names()).toEqual(second.map((emotion) => emotion[0]));
    });

    it("renames per keystroke by replacing the frozen list, and deletes the final edited row, then the rest", () => {
        const first = emotions("joy", 3);
        installCharacters(first, []);
        selectCharacter("c1");
        render();
        // The list is immutable: a rename replaces it, copying only its pair; the
        // other pairs are shared.
        const list = record("c1").emotionImages;
        expect(Object.isFrozen(list)).toBe(true);
        expect(isRecordWrapper(list)).toBe(false);
        const kept = list[0];
        input(rows()[2].name, "e");
        input(rows()[2].name, "ed");
        expect(record("c1").emotionImages).not.toBe(list);
        expect(record("c1").emotionImages[0]).toBe(kept);
        expect(Object.isFrozen(record("c1").emotionImages)).toBe(true);
        expect(record("c1").emotionImages.map((emotion) => [...emotion])).toEqual([
            first[0],
            first[1],
            ["ed", "joy/2.png"],
        ]);
        expect(names()).toEqual(["joy 0", "joy 1", "ed"]);
        // The row just typed into is the one the delete unmounts.
        rows()[2].remove.click();
        flushSync();
        expect(record("c1").emotionImages.map((emotion) => [...emotion])).toEqual([first[0], first[1]]);
        expect(names()).toEqual(["joy 0", "joy 1"]);
        input(rows()[1].name, "last");
        rows()[1].remove.click();
        flushSync();
        rows()[0].remove.click();
        flushSync();
        expect(record("c1").emotionImages).toEqual([]);
        expect(names()).toEqual([]);
        expect(Object.isFrozen(record("c1").emotionImages)).toBe(true);
    });
});

// The additional-asset table of the same tab: the list is immutable, so a rename replaces it per
// keystroke, a delete filters it, and an add appends to the latest list of the character the picker
// was opened for, found again by `chaId` after the awaits. The search hold keeps a renamed row
// visible under its query only for the list the rename made.
describe("CharConfig additional assets", () => {
    const assets = (count: number): Asset[] =>
        Array.from({ length: count }, (_, i) => [`Asset ${i}`, `assets/${i}.png`, "png"]);
    function renderAssets() {
        instance = mount(CharConfig, { target });
        flushSync();
        CharConfigSubMenu.set(1);
        flushSync();
        button(language.additionalAssets)!.click();
        flushSync();
    }
    const table = () =>
        [...target.querySelectorAll("table")].find((node) =>
            node.querySelector(`input[placeholder="${language.search}"]`),
        )!;
    const search = () => table().querySelector<HTMLInputElement>(`input[placeholder="${language.search}"]`)!;
    const nameInputs = () => [...table().querySelectorAll<HTMLInputElement>('input[placeholder="..."]')];
    const rowNames = () => nameInputs().map((node) => node.value);
    const addButton = () => table().querySelector<HTMLButtonElement>("th button")!;
    const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
    const settleAdd = async () => {
        for (let i = 0; i < 6; i++) await Promise.resolve();
        flushSync();
    };

    it("renames per keystroke under a query (the row stays visible), matches again for any other list, and deletes by source index", () => {
        installCharacters(
            [],
            [],
            [...assets(2), ["Target", "assets/t.png", "png"], ["Other target", "assets/o.png", "png"]],
        );
        selectCharacter("c1");
        renderAssets();
        const original = record("c1").additionalAssets;
        expect(Object.isFrozen(original)).toBe(true);
        expect(isRecordWrapper(original)).toBe(false);
        expect(rowNames()).toEqual(["Asset 0", "Asset 1", "Target", "Other target"]);

        input(search(), "target");
        expect(rowNames()).toEqual(["Target", "Other target"]);
        input(nameInputs()[0], "R");
        expect(rowNames()).toEqual(["R", "Other target"]);
        input(nameInputs()[0], "Renamed");
        expect(rowNames()).toEqual(["Renamed", "Other target"]);
        const renamed = record("c1").additionalAssets;
        expect(renamed).not.toBe(original);
        expect(Object.isFrozen(renamed)).toBe(true);
        expect(renamed[0]).toBe(original[0]);
        expect(renamed[3]).toBe(original[3]);
        expect(plain(renamed)).toEqual([
            ...assets(2),
            ["Renamed", "assets/t.png", "png"],
            ["Other target", "assets/o.png", "png"],
        ]);
        expect(plain(original)[2]).toEqual(["Target", "assets/t.png", "png"]);

        // A list the component's own rename did not make matches again under the same query.
        record("c1").additionalAssets = [...renamed, ["Target C", "assets/c.png", "png"]];
        flushSync();
        expect(rowNames()).toEqual(["Other target", "Target C"]);
        // A changed query drops the hold.
        input(nameInputs()[0], "Also renamed");
        expect(rowNames()).toEqual(["Also renamed", "Target C"]);
        input(search(), "renamed");
        expect(rowNames()).toEqual(["Renamed", "Also renamed"]);
        input(search(), "");
        expect(rowNames()).toEqual(["Asset 0", "Asset 1", "Renamed", "Also renamed", "Target C"]);

        // Delete by the row's source index: the only button in its row.
        input(search(), "target");
        expect(rowNames()).toEqual(["Target C"]);
        nameInputs()[0].closest("tr")!.querySelector("button")!.click();
        flushSync();
        expect(rowNames()).toEqual([]);
        expect(target.textContent).toContain(language.noMatchingAssets);
        expect(plain(record("c1").additionalAssets)).toEqual([
            ...assets(2),
            ["Renamed", "assets/t.png", "png"],
            ["Also renamed", "assets/o.png", "png"],
        ]);
        expect(Object.isFrozen(record("c1").additionalAssets)).toBe(true);
        // An in-place write into the live list is refused.
        expect(() => (record("c1").additionalAssets[0][0] = "x")).toThrow(TypeError);
    });

    it("adds to the latest list of the character the picker was opened for, after a switch and an edit meanwhile", async () => {
        installCharacters([], [], assets(1));
        selectCharacter("c1");
        renderAssets();
        let release: (files: File[]) => void = () => {};
        picker.current = () => new Promise((resolve) => (release = resolve));
        addButton().click();
        await Promise.resolve();
        // Meanwhile: the list is replaced (an edit elsewhere) and another character is selected.
        record("c1").additionalAssets = [...record("c1").additionalAssets, ["Meanwhile", "assets/m.png", "png"]];
        selectCharacter("c2");
        flushSync();
        expect(rowNames()).toEqual(["Asset 0"]);
        release([new File(["x"], "picked.png"), new File(["y"], "clip.mp4")]);
        await settleAdd();
        expect(plain(record("c1").additionalAssets)).toEqual([
            ...assets(1),
            ["Meanwhile", "assets/m.png", "png"],
            ["picked.png", "key-picked.png", "png"],
            ["clip.mp4", "key-clip.mp4", "mp4"],
        ]);
        expect(Object.isFrozen(record("c1").additionalAssets)).toBe(true);
        expect(plain(record("c2").additionalAssets)).toEqual(assets(1));
        // Back on c1, the rows show the appended list.
        selectCharacter("c1");
        flushSync();
        expect(rowNames()).toEqual(["Asset 0", "Meanwhile", "picked.png", "clip.mp4"]);
    });
});

it("opens structured memory ahead of older flags and retains the legacy memory buttons otherwise", async () => {
    vi.useFakeTimers();
    installCharacters([], []);
    selectCharacter("c1");
    // The advanced tab uses the character's stored greeting list.
    Object.assign(record("c1"), {
        alternateGreetings: [],
        bias: [],
        supaMemory: true,
        personality: "",
        scenario: "",
        additionalData: { creator: "", character_version: "" },
        depth_prompt: { depth: 0, prompt: "" },
    });
    instance = mount(CharConfig, { target });
    flushSync();
    CharConfigSubMenu.set(2);
    flushSync();
    const { setChatMeta, currentChatRef } = await import("src/ts/storage/chatStore.svelte");
    try {
        const ref = currentChatRef()!;
        // Unset mode shows no legacy SupaMemory textarea or HypaV2/V3/Structured button.
        expect(button(language.structuredMemory.panel.title)).toBeUndefined();
        expect(button(language.hypaMemoryV3Modal)).toBeUndefined();
        expect(target.textContent).not.toContain(language.SuperMemory);

        for (const [mode, label] of [
            ["structuredMemory", language.structuredMemory.panel.title],
            ["hypaV3", language.hypaMemoryV3Modal],
        ] as const) {
            setChatMeta(ref, { memoryMode: mode });
            hypaV3ModalOpen.set(false);
            flushSync();
            const opener = button(label);
            expect(opener, mode).toBeDefined();
            if (mode === "structuredMemory") {
                expect(button(language.hypaMemoryV3Modal)).toBeUndefined();
            } else {
                expect(button(language.structuredMemory.panel.title)).toBeUndefined();
            }
            opener!.click();
            flushSync();
            expect(get(hypaV3ModalOpen)).toBe(true);
        }
    } finally {
        hypaV3ModalOpen.set(false);
        vi.clearAllTimers();
        vi.useRealTimers();
    }
});

const inlay = () => target.querySelector<HTMLInputElement>(`input[alt="${language.inlayViewScreen}"]`)!;
const viewScreen = () =>
    [...target.querySelectorAll("select")].find((node) => node.querySelector('option[value="imggen"]'))!;

it("turns the inlay view screen off after a switch from image generation to emotions without any additional assets", () => {
    installCharacters([], []);
    selectCharacter("c1");
    const character = editedCharacter();
    character.viewScreen = "imggen";
    character.additionalAssets = undefined;
    character.newGenData = inlayScreenGenData("imggen", false);
    render();

    inlay().click();
    flushSync();
    expect(character.inlayViewScreen).toBe(true);
    changeSelect(viewScreen(), "emotion");
    flushSync();
    inlay().click();
    flushSync();

    expect(character.inlayViewScreen).toBe(false);
    expect(character.newGenData).toEqual(inlayScreenGenData("emotion", false));
});

it.each([
    ["imggen", { prompt: "my style, {{slot}}" }],
    ["emotion", { emotionInstructions: "Pick one of: {{slot}}" }],
] as const)(
    "keeps the text written for the %s view screen when its inlay option or the screen changes",
    (mode, written) => {
        installCharacters([], []);
        selectCharacter("c1");
        const character = editedCharacter();
        character.viewScreen = mode;
        character.newGenData = { ...inlayScreenGenData(mode, false), ...written };
        render();

        inlay().click();
        flushSync();
        expect(character.inlayViewScreen).toBe(true);
        // The texts left as they came follow the mode.
        expect(character.newGenData).toEqual({ ...inlayScreenGenData(mode, true), ...written });

        for (const next of ["none", mode] as const) {
            changeSelect(viewScreen(), next);
            flushSync();
            expect(character.viewScreen).toBe(next);
            expect(character.newGenData).toEqual({ ...inlayScreenGenData(next, true), ...written });
        }
    },
);

describe("CharConfig greeting and bias rows", () => {
    const plain = (value: unknown) => JSON.parse(JSON.stringify(value));

    function renderRows(fields: { alternateGreetings?: string[]; bias?: [string, number][] }) {
        installFlatDatabaseWithChats({
            characters: ["1", "2"].map((n) => ({
                ...createBlankChar(),
                additionalData: { creator: "", character_version: "" },
                depth_prompt: { depth: 0, prompt: "" },
                ...structuredClone(fields),
                chaId: `c${n}`,
                chatPage: 0,
                chats: [{ id: `k${n}`, name: "K", note: "", localLore: [], message: [] }],
            })),
        });
        selectCharacter("c1");
        CharConfigSubMenu.set(2);
        instance = mount(CharConfig, { target });
        flushSync();
    }

    /** Chrome commits an edited, focused control while a removal or a move takes it out of the DOM; happy-dom does not. */
    function commitWhenDetached(control: HTMLElement) {
        const commit = vi.fn(() => control.dispatchEvent(new Event("change", { bubbles: true })));
        const detach = (node: unknown) => {
            if (node instanceof Node && control.isConnected && node.contains(control) && !commit.mock.calls.length) {
                commit();
            }
        };
        const { before: elementBefore, remove } = Element.prototype;
        const { before: textBefore } = CharacterData.prototype;
        const spies = [
            vi.spyOn(Element.prototype, "remove").mockImplementation(function (this: Element) {
                detach(this);
                remove.call(this);
            }),
            vi.spyOn(Element.prototype, "before").mockImplementation(function (this: Element, ...nodes) {
                nodes.forEach(detach);
                elementBefore.apply(this, nodes);
            }),
            vi.spyOn(CharacterData.prototype, "before").mockImplementation(function (this: CharacterData, ...nodes) {
                nodes.forEach(detach);
                textBefore.apply(this, nodes);
            }),
        ];
        onTestFinished(() => spies.forEach((spy) => spy.mockRestore()));
        return commit;
    }

    describe("alternate greetings", () => {
        const areas = () => [...target.querySelectorAll<HTMLTextAreaElement>('tr textarea[placeholder="..."]')];
        const shown = () => areas().map((area) => area.value);
        const stored = () => plain(editedCharacter().alternateGreetings);
        /** Another device's list for the edited character. */
        const storeGreetings = (alternateGreetings: string[]) =>
            applyRawCharacter("c1", { ...plain(editedCharacter()), alternateGreetings });
        const press = (area: HTMLElement, icon: string) => {
            area.closest("tr")!.querySelector<HTMLButtonElement>(`button:has(svg.lucide-${icon})`)!.click();
            flushSync();
        };
        const type = (area: HTMLTextAreaElement, text: string) => {
            area.focus();
            area.value = text;
            area.dispatchEvent(new Event("input", { bubbles: true }));
            flushSync();
        };

        beforeEach(() => {
            textArea.real = true;
            vi.mocked(alertConfirm).mockClear();
        });
        afterEach(() => {
            textArea.real = false;
        });

        it("asks before a greeting with text is deleted, and deletes an empty one at once", async () => {
            renderRows({ alternateGreetings: ["written", ""] });
            vi.mocked(alertConfirm).mockResolvedValueOnce(false);
            press(areas()[0], "trash");
            await settle();
            expect(stored()).toEqual(["written", ""]);
            expect(alertConfirm).toHaveBeenCalledExactlyOnceWith(language.altGreetRemoveConfirm);

            press(areas()[1], "trash");
            expect(stored()).toEqual(["written"]);
            expect(alertConfirm).toHaveBeenCalledOnce();

            vi.mocked(alertConfirm).mockResolvedValueOnce(true);
            press(areas()[0], "trash");
            await settle();
            expect(stored()).toEqual([]);
        });

        it("deletes each greeting it asked about once when quick taps queue several questions", async () => {
            renderRows({ alternateGreetings: ["same", "same", "other"] });
            for (const row of [0, 0, 2]) {
                vi.mocked(alertConfirm).mockResolvedValueOnce(true);
                press(areas()[row], "trash");
            }
            await settle();
            expect(alertConfirm).toHaveBeenCalledTimes(3);
            expect(stored()).toEqual(["same"]);
        });

        it.each<[string, () => void]>([
            ["another device rewrites it", () => storeGreetings(["rewritten", "b"])],
            ["another device moves it", () => storeGreetings(["b", "a"])],
            ["another character is selected", () => selectCharacter("c2")],
            [
                "the editor closes and another character is selected",
                () => {
                    void unmount(instance!);
                    instance = null;
                    selectCharacter("c2");
                },
            ],
        ])("deletes nothing on a yes when %s while the question is open", async (_, change) => {
            renderRows({ alternateGreetings: ["a", "b"] });
            let answer!: (yes: boolean) => void;
            vi.mocked(alertConfirm).mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
            press(areas()[0], "trash");
            expect(stored()).toEqual(["a", "b"]);
            change();
            flushSync();
            const greetings = () =>
                plain(characterList().map((entry) => (entry as ClientCharacter).alternateGreetings));
            const before = greetings();
            answer(true);
            await settle();
            expect(greetings()).toEqual(before);
        });

        it.each([
            ["last", 2, ["", "middle"]],
            ["first", 0, ["middle", ""]],
        ] as const)(
            "deleting the %s greeting while its text is edited leaves the others unchanged",
            async (_, index, left) => {
                renderRows({ alternateGreetings: ["", "middle", ""] });
                const area = areas()[index];
                type(area, "typed");
                const commit = commitWhenDetached(area);
                vi.mocked(alertConfirm).mockResolvedValueOnce(true);
                press(area, "trash");
                await settle();

                expect(stored()).toEqual(left);
                expect(shown()).toEqual(left);
                expect(commit, "the edited row itself leaves the DOM").toHaveBeenCalledOnce();
            },
        );

        it.each([
            ["up", 0, ["typed", "", "last"], ["more", "", "last"]],
            ["down", 2, ["", "last", "typed"], ["", "last", "more"]],
        ] as const)("moving an edited greeting %s takes its text box along", (direction, index, moved, edited) => {
            renderRows({ alternateGreetings: ["", "", "last"] });
            const area = areas()[1];
            type(area, "typed");
            commitWhenDetached(area);
            press(area, `arrow-${direction}`);

            expect(stored()).toEqual(moved);
            expect(shown()).toEqual(moved);
            expect(areas().indexOf(area)).toBe(index);
            type(area, "more");
            expect(stored()).toEqual(edited);
        });

        describe("the chats that use them", () => {
            type Held = { fmIndex: number; characterVersionId?: string; trashedAt?: number; unloaded?: true };

            /** Renders c1 with the greetings a, b and c, and holds `chats` by id as its chats on the server. */
            function renderWithChats(chats: Record<string, Held>) {
                renderRows({ alternateGreetings: ["a", "b", "c"] });
                editedCharacter().firstMessage = "main";
                const records = Object.entries(chats).map(([id, { trashedAt = null, unloaded, ...fields }]) => ({
                    characterId: "c1",
                    id,
                    revision: "r1",
                    ...(unloaded
                        ? { name: id, ...fields }
                        : { trashedAt, data: { id, name: id, note: "", localLore: [], message: [], ...fields } }),
                }));
                const orders = [{ characterId: "c1", revision: "o1", ids: Object.keys(chats) }];
                seedChats(records, orders);
                assembleChats([{ chaId: "c1" }], records as Parameters<typeof assembleChats>[1], orders);
                flushSync();
                onTestFinished(() => void forgetCharacter("c1"));
            }
            const opensWith = () =>
                Object.fromEntries(
                    chatList("c1").map(({ id, fmIndex }) => [id, greetingText(editedCharacter(), fmIndex)]),
                );
            /** The greeting numbers sent to the server, by chat. */
            const sent = () =>
                Object.fromEntries(
                    takeChatWork(new Set()).groups.map(({ chatId, ops }) => [
                        chatId,
                        ops.map((op) => (op.op === "meta" ? op.set : op)),
                    ]),
                );
            const deleteFirst = async () => {
                vi.mocked(alertConfirm).mockResolvedValueOnce(true);
                press(areas()[0], "trash");
                await settle();
            };

            it.each<[string, () => void | Promise<void>, string[], string, Record<string, number>]>([
                ["deleted", deleteFirst, ["b", "c"], "main", { onA: -1, onB: 0, onC: 1, unloaded: 1 }],
                ["moved", () => press(areas()[0], "arrow-down"), ["b", "a", "c"], "a", { onA: 1, onB: 0 }],
            ])("open with the same text after a greeting is %s", async (_, act, greetings, onA, numbers) => {
                renderWithChats({
                    onMain: { fmIndex: -1 },
                    onA: { fmIndex: 0 },
                    onB: { fmIndex: 1 },
                    onC: { fmIndex: 2 },
                    unloaded: { fmIndex: 2, unloaded: true },
                });
                selectChat("c1", "onB");
                flushSync();
                await act();

                expect(stored()).toEqual(greetings);
                expect(opensWith()).toEqual({ onMain: "main", onA, onB: "b", onC: "c", unloaded: "c" });
                expect(sent()).toEqual(
                    Object.fromEntries(Object.entries(numbers).map(([id, fmIndex]) => [id, [{ fmIndex }]])),
                );
            });

            it("keep their number on a stored version and in the trash", async () => {
                renderWithChats({
                    onMain: { fmIndex: -1 },
                    pinned: { fmIndex: 1, characterVersionId: "stored" },
                    trashed: { fmIndex: 1, trashedAt: 5 },
                });
                await deleteFirst();

                expect(stored()).toEqual(["b", "c"]);
                expect(chatList("c1").map(({ fmIndex }) => fmIndex)).toEqual([-1, 1, 1]);
                expect(sent()).toEqual({});
            });

            it("still follow when one of them takes no edit", async () => {
                renderWithChats({ onB: { fmIndex: 1 }, refused: { fmIndex: 1 }, onC: { fmIndex: 2 } });
                quarantineChat({ key: "c1\u0000refused", seq: 1, ops: [{ op: "meta", set: { name: "refused" } }] });
                replaceFeedLocks([
                    {
                        characterId: "c1",
                        id: "refused",
                        revision: "r1",
                        streaming: [{ messageId: "reply", generationId: "job", seq: 1 }],
                    },
                ]);
                await deleteFirst();

                expect(stored()).toEqual(["b", "c"]);
                expect(opensWith()).toMatchObject({ onB: "b", onC: "c" });
            });
        });

        describe("the card's texts that use their numbers", () => {
            const lore = (comment: string, content: string) => ({ comment, key: "", content }) as loreBook;
            const deleteRow = async (row: number) => {
                vi.mocked(alertConfirm).mockResolvedValueOnce(true);
                press(areas()[row], "trash");
                await settle();
            };
            const notices = () => vi.mocked(alertNormal).mock.calls.map(([text]) => text);
            const notice = language.altGreetNumbersNotice;

            beforeEach(() => {
                vi.mocked(alertNormal).mockClear();
            });

            it.each<[string, () => void | Promise<void>, number[], [string, string]]>([
                ["moved", () => press(areas()[2], "arrow-up"), [0, 1, 3, 2, 9], ["on a, on b, on c", ""]],
                ["deleted", () => deleteRow(0), [0, -1, 1, 2, 9], ["on b, on c", "on a"]],
            ])(
                "lore stays with its greeting after one is %s, and a notice names it",
                async (_, act, numbers, names) => {
                    renderRows({ alternateGreetings: ["a", "b", "c"] });
                    editedCharacter().globalLore = Object.entries({
                        "on main": 0,
                        "on a": 1,
                        "on b": 2,
                        "on c": 3,
                        "on none": 9,
                    }).map(([name, number]) => lore(name, `@@depth 1\n@@is_greeting ${number}\nRules`));
                    await act();

                    expect(editedCharacter().globalLore.map(({ content }) => content)).toEqual(
                        numbers.map((number) => `@@depth 1\n@@is_greeting ${number}\nRules`),
                    );
                    expect(notices()).toEqual([notice(...names, "")]);
                },
            );

            it("a notice names the texts that call {{firstmsgindex}} under any of its names", () => {
                renderRows({ alternateGreetings: ["a", "{{First Message Index}}"] });
                Object.assign(editedCharacter(), {
                    desc: "{{#if {{equal::{{firstmsgindex}}::1}}}}At sea{{/if}}",
                    backgroundHTML: "<p>{{first_msg_index}}</p>",
                    globalLore: [lore("Sea", "{{FIRSTMSGINDEX}}")],
                    customscript: [{ comment: "", in: "x", out: "{{first-msg-index}}", type: "editdisplay" }],
                    triggerscript: [
                        {
                            comment: "",
                            type: "start",
                            conditions: [],
                            effect: [{ type: "triggerlua", code: 'cbs("{{firstmessageindex}}")' }],
                        },
                    ],
                });
                press(areas()[0], "arrow-down");

                const { altGreet, description, loreBook, regexScript, triggerScript, backgroundHTML } = language;
                expect(notices()).toEqual([
                    notice(
                        "",
                        "",
                        [altGreet, description, loreBook, regexScript, triggerScript, backgroundHTML].join(", "),
                    ),
                ]);
            });

            it("no notice appears for a card that uses no number, or none of a greeting that moved", async () => {
                renderRows({ alternateGreetings: ["a", "b", "c", "d"] });
                Object.assign(editedCharacter(), {
                    firstMessage: "{{char}} {{firstmsgindexes}} firstmsgindex",
                    globalLore: [
                        lore("on main", "@@is_greeting 0\nRules"),
                        lore("on a", "@@is_greeting 1\nRules"),
                        lore("quoted", "Text\n@@is_greeting 2"),
                    ],
                });
                press(areas()[1], "arrow-down");
                await deleteRow(3);

                expect(stored()).toEqual(["a", "c", "b"]);
                expect(notices()).toEqual([]);
            });

            it("a row of presses shows one notice, and a deletion names only what it switches off", async () => {
                renderRows({ alternateGreetings: ["a", "b", "c", "d"] });
                editedCharacter().firstMessage = "{{firstmsgindex}}";
                editedCharacter().globalLore = ["a", "b", "c", "d"].map((name, i) =>
                    lore(name, `@@is_greeting ${i + 1}`),
                );
                for (const row of [3, 2, 1]) press(areas()[row], "arrow-up");
                expect(stored()).toEqual(["d", "a", "b", "c"]);
                expect(notices()).toEqual([notice("a, b, c, d", "", language.firstMessage)]);

                await deleteRow(1);
                expect(notices().slice(1)).toEqual([notice("", "a", "")]);
                expect(editedCharacter().globalLore.map(({ content }) => content)).toEqual(
                    [-1, 2, 3, 1].map((number) => `@@is_greeting ${number}`),
                );
            });

            it("a notice counts the entries after the fifth", () => {
                renderRows({ alternateGreetings: ["a", "b"] });
                editedCharacter().globalLore = [1, 2, 3, 4, 5, 6, 7].map((i) => lore(`rule ${i}`, "@@is_greeting 1"));
                press(areas()[0], "arrow-down");
                const names = `rule 1, rule 2, rule 3, rule 4, rule 5 ${language.altGreetNumbersMore(2)}`;
                expect(notices()).toEqual([notice(names, "", "")]);
            });
        });

        it("shows one row per greeting after another tab grows or shrinks the list", () => {
            renderRows({ alternateGreetings: ["a", "b"] });
            press(areas()[0], "arrow-down");
            expect(shown()).toEqual(["b", "a"]);
            for (const greetings of [["b", "", "", "c"], ["only"], [], ["", ""]]) {
                storeGreetings(greetings);
                flushSync();
                expect(shown()).toEqual(greetings);
            }
        });
    });

    it("a deleted bias row's box writes nowhere, and the remaining rows edit their own entries", () => {
        renderRows({
            bias: [
                ["a", 1],
                ["b", 2],
                ["c", 3],
            ],
        });
        const texts = () => [...target.querySelectorAll<HTMLInputElement>('tr input[placeholder="string"]')];
        const numberOf = (text: HTMLElement) =>
            text.closest("tr")!.querySelector<HTMLInputElement>('input[type="number"]')!;
        const deleted = texts()[0];
        const deletedNumber = numberOf(deleted);
        deleted.focus();
        input(deleted, "typed");
        commitWhenDetached(deleted);
        deleted.closest("tr")!.querySelector("button")!.click();
        flushSync();
        input(deleted, "typed more");
        input(deletedNumber, "50");
        expect(plain(editedCharacter().bias)).toEqual([
            ["b", 2],
            ["c", 3],
        ]);

        input(texts()[0], "bb");
        input(numberOf(texts()[1]), "42");
        expect(plain(editedCharacter().bias)).toEqual([
            ["bb", 2],
            ["c", 42],
        ]);
    });
});
