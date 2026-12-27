// @vitest-environment happy-dom

import { readFileSync } from "node:fs";
import postcss from "postcss";
import { flushSync, mount, tick, unmount } from "svelte";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { selectCharacter } from "src/ts/storage/selection.svelte";
import { settings } from "src/ts/storage/settingsViews.svelte";
import { installFlatDatabase } from "src/ts/storage/tests/installFlatDatabase";
import { getCustomBackground } from "src/ts/util";

// The chat screen's root is its own stacking context (crosscheck row 12,
// `docs/reports/surveys/pocketrisu-fix-crosscheck.md`): bot HTML with `position: fixed` and a high
// z-index stays inside it, under the app's popups and alerts (its siblings in `App.svelte`), in
// every theme. The screen's children are stubs; only the root is read.

vi.mock("../../ts/util", async (importOriginal) => ({
    ...(await importOriginal<typeof import("src/ts/util")>()),
    getCustomBackground: vi.fn(async (_path: string) => ""),
}));
vi.mock("../../ts/stores.svelte", async () =>
    (await import("src/ts/tests/storesMock")).createStoresMock({
        CharEmotion: (await import("svelte/store")).writable({}),
    }),
);
for (const child of [
    "./ResizeBox.svelte",
    "../Others/ChatList.svelte",
    "./BackgroundDom.svelte",
    "../UI/GUI/SideBarArrow.svelte",
    "../Setting/Pages/Module/ModuleChatMenu.svelte",
]) {
    vi.doMock(child, () => ({ default: () => {} }));
}
let textScreen: { customStyle: string; areaWidth?: number };
vi.doMock("./DefaultChatScreen.svelte", () => ({
    default: (_anchor: unknown, props: typeof textScreen) => {
        textScreen = props;
    },
}));
let images = 0;
vi.doMock("./TransitionImage.svelte", () => ({
    default: () => {
        images++;
    },
}));
// Svelte reports the sizes of all elements through one observer, which it makes at the first mount.
let reportSize: (entries: { target: Element }[]) => void;
vi.stubGlobal(
    "ResizeObserver",
    class {
        constructor(callback: typeof reportSize) {
            reportSize = callback;
        }
        observe() {}
        unobserve() {}
    },
);

const mounted: ReturnType<typeof mount>[] = [];
beforeEach(() => {
    installFlatDatabase({ characters: [], theme: "classic", waifuWidth: 100, waifuWidth2: 100, customBackground: "" });
    vi.mocked(getCustomBackground).mockReset().mockResolvedValue("");
});
afterEach(async () => {
    for (const instance of mounted.splice(0)) {
        await unmount(instance);
    }
    document.body.innerHTML = "";
});

describe("the chat screen root", () => {
    it.each(["metatron", "mobilechat", "waifu", "aurora"])(
        "isolates its stacking context in the %s theme",
        async (theme) => {
            settings.ui.theme = theme as typeof settings.ui.theme;
            const { default: ChatScreen } = await import("./ChatScreen.svelte");
            const target = document.createElement("div");
            document.body.appendChild(target);
            mounted.push(mount(ChatScreen, { target }));
            flushSync();
            const root = target.firstElementChild as HTMLElement;
            expect(root.classList.contains("grow")).toBe(true);
            expect(root.classList.contains("isolate")).toBe(true);
        },
    );
});

it("marks the stage and dims the sky only while a character is open in the aurora theme", async () => {
    settings.ui.theme = "aurora" as typeof settings.ui.theme;
    const { default: ChatScreen } = await import("./ChatScreen.svelte");
    const target = document.createElement("div");
    document.body.appendChild(target);
    mounted.push(mount(ChatScreen, { target }));
    flushSync();
    const root = target.firstElementChild as HTMLElement;
    expect(root.classList.contains("risu-main-stage")).toBe(true);
    expect(root.classList.contains("risu-stage-chat")).toBe(false);

    installFlatDatabase({
        characters: [{ chaId: "mina", type: "character", viewScreen: "none" }],
        theme: "aurora",
        waifuWidth: 100,
        waifuWidth2: 100,
        customBackground: "",
    });
    selectCharacter("mina");
    flushSync();
    expect(root.classList.contains("risu-stage-chat")).toBe(true);
});

it.each(["metatron", "waifu", "aurora"])(
    "tells the chat column how wide the area around it is in the %s theme",
    async (theme) => {
        const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1360);
        onTestFinished(() => width.mockRestore());
        settings.ui.theme = theme as typeof settings.ui.theme;
        const { default: ChatScreen } = await import("./ChatScreen.svelte");
        const target = document.createElement("div");
        document.body.append(target);
        mounted.push(mount(ChatScreen, { target }));
        flushSync();
        expect(textScreen.areaWidth).toBe(1360);
    },
);

describe("Waifulike in a narrow window", () => {
    async function mountWaifulike(viewScreen: string) {
        installFlatDatabase({
            characters: [{ chaId: "mina", type: "character", viewScreen }],
            theme: "waifu",
            waifuWidth: 100,
            waifuWidth2: 100,
            customBackground: "",
        });
        selectCharacter("mina");
        const { default: ChatScreen } = await import("./ChatScreen.svelte");
        const target = document.createElement("div");
        document.body.append(target);
        mounted.push(mount(ChatScreen, { target }));
        flushSync();
        return target.firstElementChild!;
    }

    it("is no wider than the window, whatever the chat holds", async () => {
        const area = await mountWaifulike("none");
        for (const element of [area, area.lastElementChild!]) {
            expect(element.classList.contains("min-w-0")).toBe(true);
        }
    });

    /** Where the picture and the chat stand in an area of `area` px: happy-dom loads no styles and has no layout. */
    function places(area: number, picturePercent: number, chatPercent: number) {
        const source = readFileSync("src/lib/ChatScreens/ChatScreen.svelte", "utf8");
        const styles = postcss.parse(source.split("<style>")[1].split("</style>")[0]);
        const [pictureWidth, chatWidth] = [picturePercent, chatPercent].map((percent) => 6.72 * percent);
        const length = (rule: string, property: string): number => {
            const found: Record<string, string> = {
                "--waifu-image": `${pictureWidth}px`,
                "--waifu-chat": `${chatWidth}px`,
            };
            styles.walkRules((candidate) => {
                if (!candidate.selectors.includes(rule)) return;
                candidate.walkDecls(({ prop, value }) => {
                    found[prop] = value;
                });
            });
            const script = (value = "0"): string =>
                value
                    .replace(/var\((--[\w-]+)\)/g, (_, name) => `(${script(found[name])})`)
                    .replace(/calc\(/g, "(")
                    .replace(/(?<!\.)\b(min|max)\(/g, "Math.$1(")
                    .replace(/([\d.]+)px/g, "$1")
                    .replace(/([\d.]+)rem/g, "$1 * 16")
                    .replace(/([\d.]+)%/g, `($1 * ${area} / 100)`);
            return new Function(`return ${script(found[property])}`)();
        };
        const [left, gap] = [length(".halfw", "margin-left"), length(".halfw", "margin-right")];
        let picture = Math.min(pictureWidth, length(".halfw", "max-width"));
        let chat = Math.min(chatWidth, length(".halfwp", "max-width"));
        // As a flexbox: what is too much is taken from both by their widths, and what is left over stands around them.
        const excess = left + picture + gap + chat - area;
        if (excess > 0) {
            chat = Math.max(length(".halfwp", "min-width"), chat - (excess * chat) / (picture + chat));
            picture = area - left - gap - chat;
        }
        const start = (area + left - picture - gap - chat) / 2;
        return [start, start + picture, start + picture + gap, start + picture + gap + chat].map(Math.round);
    }

    it.each([
        ["a phone, for the chat alone", 390, 100, 100, [0, 0, 0, 390]],
        ["a phone, for a chat of 50 % alone", 390, 100, 50, [27, 27, 27, 363]],
        ["639 px, for the chat alone", 639, 100, 100, [0, 0, 0, 639]],
        ["640 px, for both", 640, 100, 100, [0, 300, 340, 640]],
        ["640 px, for a wide picture and a chat of 50 %", 640, 150, 50, [0, 300, 340, 640]],
        ["a PC of 1360 px beside the open side menu", 896, 100, 100, [0, 428, 468, 896]],
        // Only the margin at the right gives way here: the widths and the places are those of a wider area.
        ["a PC of 1366 px", 1366, 100, 100, [60, 672, 712, 1324]],
        ["a PC of 1920 px beside the open side menu, for a wide chat", 1456, 50, 200, [282, 618, 658, 1438]],
        ["a PC of 1920 px", 1920, 100, 100, [268, 940, 980, 1652]],
    ])("shares out the width of %s", (_name, area, picture, chat, expected) => {
        expect(places(area, picture, chat)).toEqual(expected);
    });

    it("loads the picture only where it has a place, and never mounts the chat anew", async () => {
        let place = 0;
        const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(() => place);
        onTestFinished(() => width.mockRestore());
        images = 0;
        const area = await mountWaifulike("emotion");
        const chat = textScreen;
        const loaded = [images];
        for (place of [342, 0, 342]) {
            reportSize([{ target: area.querySelector(".halfw")! }]);
            flushSync();
            loaded.push(images);
        }
        expect(loaded).toEqual([0, 1, 1, 2]);
        expect(textScreen).toBe(chat);
    });
});

it("loads a changed background and ignores an older background that finishes afterward", async () => {
    const pending = new Map<string, (style: string) => void>();
    vi.mocked(getCustomBackground).mockImplementation(
        (path) => new Promise<string>((resolve) => pending.set(path, resolve)),
    );
    settings.ui.customBackground = "initial";
    const { default: ChatScreen } = await import("./ChatScreen.svelte");
    const target = document.createElement("div");
    document.body.append(target);
    mounted.push(mount(ChatScreen, { target }));
    flushSync();
    pending.get("initial")!("background: url('data:,initial')");
    await tick();
    flushSync();
    const background = () => target.querySelector<HTMLElement>(".h-full.w-full")!.style.backgroundImage;
    expect(background()).toContain("data:,initial");

    // A single change must finish even if the effect reruns during its own loading work.
    settings.ui.customBackground = "single-change";
    flushSync();
    expect(pending.has("single-change")).toBe(true);
    pending.get("single-change")!("background: url('data:,single-change')");
    await tick();
    flushSync();
    expect(background()).toContain("data:,single-change");

    settings.ui.customBackground = "older";
    flushSync();
    settings.ui.customBackground = "newer";
    flushSync();
    pending.get("newer")!("background: url('data:,newer')");
    await tick();
    flushSync();
    expect(background()).toContain("data:,newer");
    pending.get("older")!("background: url('data:,older')");
    await tick();
    flushSync();
    expect(background()).toContain("data:,newer");
});

it.each([
    ["on the picture of Waifulike", { theme: "waifu" }, "var(--risu-text-screen)"],
    ["on a custom background", { theme: "classic", customBackground: "picture" }, "var(--risu-text-screen)"],
    ["in a person's own color", { theme: "waifu", textScreenColor: "#112233" }, "#11223380"],
])("draws the screen behind the text %s", async (_name, ui, background) => {
    vi.mocked(getCustomBackground).mockImplementation(async (path) => (path ? `background: url("${path}")` : ""));
    Object.assign(settings.ui, ui);
    const { default: ChatScreen } = await import("./ChatScreen.svelte");
    const target = document.createElement("div");
    document.body.append(target);
    mounted.push(mount(ChatScreen, { target }));
    flushSync();
    await tick();
    flushSync();
    expect(textScreen.customStyle).toContain(`background: ${background};`);
});
