import { expect, settle, test as base, type Page } from "./fixtures";
import { isolateContext, openApp } from "../util/playwright/stack.mjs";
import { startProvider } from "./tests/provider";

// What a real browser requests for a card's content, which the simulated page of the unit tests cannot show
// (`src/ts/parser/remoteMedia.ts`, `src/ts/parser/remoteMediaTrust.svelte.ts`). A loopback server stands for the
// author's and logs each request, before and after the question of `src/lib/ChatScreens/RemoteMediaBanner.svelte` and
// its dialog.

const PLAYER = "www.youtube.com";

/** Names one file in each way a card can. The path tells the ways apart; a macro fills the card's name in. */
function card(origin: string) {
    const url = (way: string) => `${origin}/${way}?text={{char}}`;
    return {
        name: "MediaProbe",
        firstMessage: [
            `<img width="20" src="${url("image")}">`,
            `<img width="20" srcset="${url("candidates")} 1x">`,
            `<input width="20" type="image" src="${url("button")}">`,
            `<video width="20" poster="${url("poster")}" src="${url("video")}"></video>`,
            `<audio><source src="${url("sound")}"></audio>`,
            `<table background="${url("table")}"><tbody><tr><td>x</td></tr></tbody></table>`,
            `<svg width="20" height="20"><image width="20" height="20" href="${url("svg")}"></image></svg>`,
            `<p style="background:url(${url("style")})">styled</p>`,
            `<style>@font-face{font-family:probe;src:url(${url("font")})}`,
            `.sheet{font-family:probe;background:url(${url("sheet")})}</style><p class="sheet">sheet</p>`,
            `<iframe src="https://${PLAYER}/embed/probe?text={{char}}"></iframe>`,
            `<div risu-ctrl="bgm___auto___${url("music")}"></div>`,
            "SCRIPTED",
        ].join("\n"),
        backgroundHTML: `<img src="${url("background")}">`,
        customscript: [
            { comment: "", in: "SCRIPTED", out: `<img width="20" src="${url("script")}">`, type: "editdisplay" },
        ],
    };
}
/** All of them but the player and the music marker, which plays the app's own sounds only. */
const ways = ["background", "button", "candidates", "font", "image", "poster", "script"]
    .concat(["sheet", "sound", "style", "svg", "table", "video"])
    .sort();

const test = base.extend<{ media: { host: string; requested: () => string[]; forget: () => void } }>({
    media: async ({ page, baseURL }, use) => {
        let log: string[] = [];
        const server = await startProvider((request, response) => {
            log.push(request.url!);
            response.writeHead(200, {
                "access-control-allow-origin": "*",
                "cache-control": "no-store",
                "content-type": "image/svg+xml",
            });
            response.end('<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"></svg>');
        });
        const blocked = await isolateContext(page.context());
        // The dialog about the servers is closed to the page (`src/ts/gui/serverDialog.ts`), and to Playwright with it.
        await page.addInitScript(() => {
            const attachShadow = Element.prototype.attachShadow;
            Element.prototype.attachShadow = function (init) {
                return attachShadow.call(this, { ...init, mode: "open" });
            };
        });
        try {
            await openApp(page, baseURL!);
            await settle(page);
            await page.evaluate(async (fields) => {
                const { settings } = await import("/src/ts/storage/settingsViews.svelte.ts");
                const { createNewCharacter, changeChar } = await import("/src/ts/characters.ts");
                const { updateCharacter } = await import("/src/ts/storage/characterStore.svelte.ts");
                settings.ui.didFirstSetup = true;
                const chaId = createNewCharacter();
                updateCharacter(chaId, fields);
                await changeChar(chaId);
            }, card(server.origin));
            await settle(page);
            await page.getByRole("button", { name: /Open most recent chat/ }).click();
            await use({
                host: new URL(server.origin).host,
                requested: () => [...new Set(log.map((url) => url.slice(1).split("?")[0]))].sort(),
                forget: () => (log = []),
            });
            expect(blocked.filter((url: string) => url.includes(PLAYER))).toEqual([]);
        } finally {
            await server.close("force");
        }
    },
});

const question = (page: Page) =>
    page.getByRole("region", { name: "Load pictures, sounds and fonts from other servers?" });
/** Opens the dialog, in which alone a server can be allowed. */
async function choose(page: Page) {
    await question(page).getByRole("button", { name: "Choose servers" }).click();
    return page.getByRole("dialog", { name: "Load pictures, sounds and fonts from these servers?" });
}

/** Until the greeting stands there and the page had time to request what it names. */
async function shown(page: Page) {
    await expect(page.locator(".chattext img").first()).toBeVisible({ timeout: 60_000 });
    await expect(page.locator(".chattext .x-risu-sheet")).toBeVisible();
    await settle(page);
}

test("a card's server gets no request before the person agrees, and then one for each file", async ({
    page,
    media: { host, requested, forget },
}) => {
    await shown(page);
    const dialog = await choose(page);
    await expect(dialog).toContainText(`http://${host}/`);
    await expect(dialog).toContainText("text=MediaProbe");
    expect(requested()).toEqual([]);

    await dialog.getByText(PLAYER, { exact: true }).click();
    await dialog.getByRole("button", { name: "Load these" }).click();
    await expect(question(page)).toHaveCount(0);
    await expect.poll(requested).toEqual(ways);
    await expect(page.locator(".chattext iframe")).toHaveCount(0);
    await settle(page);

    forget();
    await page.reload();
    await shown(page);
    await expect.poll(requested).toEqual(ways);
    await expect(question(page)).toHaveCount(0);
});

test("a refused server gets no request after a reload either, until a tapped picture asks again", async ({
    page,
    media: { host, requested },
}) => {
    await shown(page);
    await question(page).getByRole("button", { name: "Don't load" }).click();
    await expect(question(page)).toHaveCount(0);
    await settle(page);
    await page.reload();
    await shown(page);
    await expect(question(page)).toHaveCount(0);
    expect(requested()).toEqual([]);

    await page.locator(".chattext img").first().click();
    const dialog = await choose(page);
    await expect(dialog).toContainText(host);
    await expect(dialog).not.toContainText(PLAYER);
    await dialog.getByRole("button", { name: "Load these" }).click();
    await expect.poll(requested).toEqual(ways);
});
