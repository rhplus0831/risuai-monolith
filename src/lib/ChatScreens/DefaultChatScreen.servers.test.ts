// @vitest-environment happy-dom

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
async function mountBar(label: string) {
    const { target } = await mountComposer();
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
