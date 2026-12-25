// @vitest-environment happy-dom

import { expect, it, vi } from "vitest";
import { language } from "src/lang";
import { shownServerDialog } from "src/ts/gui/tests/shownServerDialog";
import { flushSync, mountComposer, selectChat, setupComposerTests } from "./tests/defaultChatScreenHarness";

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
