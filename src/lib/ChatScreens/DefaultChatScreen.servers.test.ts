// @vitest-environment happy-dom

import { readFileSync } from "node:fs";
import postcss from "postcss";
import { expect, it, vi } from "vitest";
import { language } from "src/lang";
import { shownServerDialog } from "src/ts/gui/tests/shownServerDialog";
import { flushSync, mountComposer, selectChat, setupComposerTests, until } from "./tests/defaultChatScreenHarness";

const { io, transcript, authFetch, tts } = await vi.hoisted(async () =>
    (await import("./tests/defaultChatScreenHarness")).createComposerMocks(vi),
);

vi.mock("src/ts/process/tts", () => tts);
vi.mock("src/ts/alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({
        alertConfirm: io.confirm,
        alertError: io.alertError,
    }),
);
vi.mock("src/ts/storage/serverAuth", async () =>
    (await import("src/ts/storage/tests/serverAuthMock")).createServerAuthMock({ authFetch }),
);
vi.mock("src/ts/util", async (original) => ({
    ...(await original<typeof import("src/ts/util")>()),
    selectMultipleFileHandles: io.selectFiles,
}));

setupComposerTests(io, transcript);
vi.doUnmock("./CreatorQuote.svelte");

// The bars above the transcript that ask about servers of the open chat's content.

/** The bar named `label`. `ask` presses its first button, which opens the dialog. */
async function mountBar(label: string, options?: Parameters<typeof mountComposer>[0]) {
    const { target } = await mountComposer(options);
    const bar = () => target.querySelector(`[aria-label="${label}"]`);
    const ask = () => {
        flushSync();
        bar()!.querySelector("button")!.click();
        return shownServerDialog()!;
    };
    return { bar, ask };
}

it("asks about the servers that the open chat's content waits for, until another chat opens", async () => {
    const { bar, ask } = await mountBar(language.remoteMedia.askInChat);
    const { mediaGate, waitForMedia } = await import("src/ts/parser/remoteMediaTrust.svelte");
    const releases = ["c", "someone-else"].map((chaId) =>
        waitForMedia(mediaGate(chaId), new Map([[`${chaId}.example`, `https://${chaId}.example/a.png`]])),
    );
    const dialog = ask();
    expect(dialog.textContent).toContain("https://c.example/a.png");
    expect(dialog.textContent).not.toContain("someone-else");
    flushSync(() => selectChat("c", "b"));
    expect(shownServerDialog()).toBeUndefined();
    expect(bar()).not.toBeNull();
    for (const release of releases) release();
    flushSync();
    expect(bar()).toBeNull();
});

it("asks about the server of an imported stylesheet, until another chat opens", async () => {
    const { bar, ask } = await mountBar(language.cssImportTrust.blockedTitle);
    const { recordBlockedCssImport } = await import("src/ts/parser/cssImportTrust.svelte");
    recordBlockedCssImport("styles.example", "https://styles.example/a.css");
    expect(ask().textContent).toContain("https://styles.example/a.css");
    flushSync(() => selectChat("c", "b"));
    expect(shownServerDialog()).toBeUndefined();
    expect(bar()).not.toBeNull();
});

/** What `src/styles.css` says about an element of the chat screen: happy-dom loads no styles. */
function declared(element: Element) {
    const found: Record<string, string> = {};
    postcss.parse(readFileSync("src/styles.css", "utf8")).walkRules(/^\.chat-screen-/, (rule) => {
        if (!rule.selectors.some((selector) => element.matches(selector))) return;
        rule.walkDecls(({ prop, value }) => {
            found[prop] = value;
        });
    });
    return found;
}

/** Where the bars begin and end in a chat column of `column` px: happy-dom has no layout. */
function edges(bars: HTMLElement, column: number) {
    const rules = declared(bars);
    const script = (value: string): string =>
        value
            .replace(
                /var\((--[\w-]+)(?:, ([^()]+))?\)/g,
                (_, name, otherwise) => `(${script(bars.style.getPropertyValue(name) || rules[name] || otherwise)})`,
            )
            .replace(/([\d.]+)px/g, "$1")
            .replace(/([\d.]+)rem/g, "$1 * 16")
            .replace(/([\d.]+)%/g, `$1 * ${column / 100}`)
            .replace(/(?<!\.)\b(min|max)\(/g, "Math.$1(");
    const [left, width] = [rules["margin-left"], rules.width].map((value) => new Function(`return ${script(value)}`)());
    return [left, left + width];
}

it("shows the bars over the emotion window and beside the side menu's arrow", async () => {
    const { bar } = await mountBar(language.remoteMedia.askInChat, { areaWidth: 1360 });
    const { mediaGate, waitForMedia } = await import("src/ts/parser/remoteMediaTrust.svelte");
    waitForMedia(mediaGate("c"), new Map([["c.example", "https://c.example/a.png"]]));
    flushSync();

    const layer = (file: string, at: RegExp) => Number(at.exec(readFileSync(file, "utf8"))![1]);
    const shown = Number(declared(bar()!)["z-index"]);
    expect(shown).toBeGreaterThan(layer("src/lib/ChatScreens/ResizeBox.svelte", /\.box \{[^}]*z-index: (\d+)/));
    expect(shown).toBeLessThan(layer("src/lib/UI/GUI/SideBarArrow.svelte", /\bz-(\d+)/));

    // The arrow takes the first 48 px of the area. Only a column that begins there makes room for it.
    const bars = bar()!.parentElement!;
    expect(edges(bars, 1360)).toEqual([230, 1130]);
    expect(edges(bars, 672)).toEqual([0, 672]);
    for (const [width, right] of [
        [412, 412],
        [950, 948],
    ]) {
        bars.style.setProperty("--chat-area-width", `${width}px`);
        expect(edges(bars, width)).toEqual([48, right]);
    }
});

it("holds back what creator notes load from other servers until the chat's question allows it", async () => {
    const ui = await mountComposer({
        configureCharacter(head) {
            head.creatorNotes = [
                "![map](https://picture.example/a.png)",
                '<p style="background:url(https://inline.example/b.png)">Inline</p>',
                "<style>.sheet{background:url(https://sheet.example/c.png)}</style>",
            ].join("\n\n");
        },
    });
    const { answerMedia, mediaQuestion } = await import("src/ts/parser/remoteMediaTrust.svelte");
    const notes = () => ui.target.querySelector(".prose")!.innerHTML;
    const loading = () => notes().match(/https:\/\/[a-z.]+/g);
    await until(() => notes().includes("Inline"));
    expect(loading()).toBeNull();
    const asked = mediaQuestion("c").map(({ server }) => server);
    expect(asked.sort()).toEqual(["inline.example", "picture.example", "sheet.example"]);

    answerMedia("c", ["picture.example"], ["inline.example", "sheet.example"]);
    flushSync();
    expect(loading()).toEqual(["https://picture.example"]);
    expect(mediaQuestion("c")).toEqual([]);
});
