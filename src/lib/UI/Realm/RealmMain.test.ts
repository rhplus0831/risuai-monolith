// @vitest-environment happy-dom

import { flushSync, mount, tick, unmount } from "svelte";
import { beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());
vi.mock("src/ts/stores.svelte", async () => (await import("src/ts/tests/storesMock")).createStoresMock());
vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());
vi.mock("src/ts/storage/realmImportClient", async (importOriginal) => ({
    ...(await importOriginal<typeof import("src/ts/storage/realmImportClient")>()),
    prepareRealmImport: vi.fn<typeof import("src/ts/storage/realmImportClient").prepareRealmImport>(),
}));

import RealmMain from "./RealmMain.svelte";
import { alertError, alertInput, alertNormal } from "src/ts/alert";
import { hubAdditionalHTML, type hubType } from "src/ts/characterCards";
import { prepareRealmImport } from "src/ts/storage/realmImportClient";
import { press } from "src/ts/tests/pointerPress";
import { language } from "src/lang";
import { settings } from "src/ts/storage/settingsViews.svelte";
import { installFlatDatabase } from "src/ts/storage/tests/installFlatDatabase";
import { REALM_TERMS_VERSION } from "src/ts/realmTerms";
import { allowCssImportHost, removeCssImportHost } from "src/ts/parser/cssImportTrust.svelte";

beforeEach(() => {
    installFlatDatabase({ characters: [], realmTermsAccepted: REALM_TERMS_VERSION });
});

beforeAll(async () => {
    // The browser loads the popup on first use; keep that import out of the tests.
    await import("./RealmPopUp.svelte");
});

async function mountListing(reply: unknown) {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json(reply));
    const target = document.createElement("div");
    document.body.appendChild(target);
    const component = mount(RealmMain, { target });
    onTestFinished(async () => {
        await unmount(component);
        target.remove();
        hubAdditionalHTML.set("");
        fetch.mockRestore();
        vi.useRealTimers();
    });
    flushSync();
    await vi.advanceTimersByTimeAsync(0);
    return { target, fetch };
}

it("hides a newly blocked creator's visible card without refetching the listing", async () => {
    settings.ui.hideAllImages = true;
    const { target, fetch } = await mountListing([
        { id: "kite", name: "Copper Kite", creator: "pilot", desc: "", tags: [] },
        { id: "fox", name: "Silver Fox", creator: "ranger", desc: "", tags: [] },
    ]);
    expect(target.textContent).toContain("Copper Kite");
    expect(target.textContent).toContain("Silver Fox");

    settings.ui.blockedRealmCreators = [{ id: "pilot", name: "Pilot" }];
    await tick();

    expect(target.textContent).not.toContain("Copper Kite");
    expect(target.textContent).toContain("Silver Fox");
    expect(fetch).toHaveBeenCalledOnce();
});

it("renders sanitized hub HTML on the first listing and updates it on later listings", async () => {
    const additionalHTML = `<section id="realm-extra" onclick="alert(1)">
            <h2>Community <em>notice</em></h2>
            <img alt="Banner" src="data:image/png;base64,AQID" onerror="alert(2)">
            <a id="unsafe-link" href="javascript:alert(3)" onmouseover="alert(4)">Unsafe link</a>
            <a id="safe-link" href="https://example.org/community">Read more</a>
            <script>globalThis.realmInjected = true</script>
        </section>`;
    const { target, fetch } = await mountListing({ cards: [], additionalHTML });
    expect(settings.ui.realmTermsAccepted).toBe(REALM_TERMS_VERSION);
    const extra = target.querySelector<HTMLElement>("#realm-extra");
    expect(extra).not.toBeNull();
    expect(extra!.querySelector("h2")?.textContent).toBe("Community notice");
    expect(extra!.querySelector("h2 em")?.textContent).toBe("notice");
    expect(extra!.querySelector("img")?.getAttribute("alt")).toBe("Banner");
    expect(extra!.querySelector("#safe-link")?.getAttribute("href")).toBe("https://example.org/community");
    expect(extra!.querySelector("#unsafe-link")?.textContent).toBe("Unsafe link");
    expect(extra!.querySelector("#unsafe-link")?.getAttribute("href")).toBe("");
    expect(extra!.querySelector("script")).toBeNull();
    for (const node of [extra!, ...extra!.querySelectorAll("*")]) {
        expect([...node.attributes].filter((attribute) => attribute.name.toLowerCase().startsWith("on"))).toEqual([]);
    }

    const refresh = [...target.querySelectorAll("button")].find((b) => b.textContent?.trim() === language.trending)!;
    for (const reply of [{ cards: [], additionalHTML: "<h2>New notice</h2>" }, { cards: [], additionalHTML: "" }, []]) {
        fetch.mockClear().mockResolvedValueOnce(Response.json(reply));
        refresh.click();
        await vi.advanceTimersByTimeAsync(0);
        expect(fetch).toHaveBeenCalledOnce();
        expect(target.querySelector("h2")?.textContent).toBe("New notice");
        expect(target.querySelector("#realm-extra")).toBeNull();
    }
});

it("updates the current listing notice when its CSS import host is allowed or removed", async () => {
    const clock = vi.spyOn(performance, "now").mockReturnValue(0);
    onTestFinished(() => clock.mockRestore());
    const host = "realm-styles.example";
    const imported = `@import "https://${host}/theme.css";`;
    const css = ".chattext .x-risu-probe{color:red;}";
    const { target, fetch } = await mountListing({
        cards: [],
        additionalHTML: `<section id="realm-extra"><style>${imported}.probe{color:red}</style></section>`,
    });
    const renderedCss = () => target.querySelector("#realm-extra style")?.textContent;
    expect(renderedCss()).toBe(css);
    try {
        allowCssImportHost(host);
        await tick();
        expect(renderedCss()).toBe(imported + css);
    } finally {
        removeCssImportHost(host);
    }
    await tick();
    expect(renderedCss()).toBe(css);
    expect(fetch).toHaveBeenCalledOnce();
});

it("fills no macro in the listing notice's styles", async () => {
    installFlatDatabase({
        characters: [],
        realmTermsAccepted: REALM_TERMS_VERSION,
        personas: [{ id: "me", name: "Nora", personaPrompt: "Lives alone in Riga", icon: "", note: "" }],
    });
    const { target } = await mountListing({
        cards: [],
        additionalHTML: `<section id="realm-extra"><style>.probe{background:url("https://hub.example/{{persona}}")}</style></section>`,
    });
    expect(target.querySelector("#realm-extra style")?.textContent).toBe(
        '.chattext .x-risu-probe{background:url("https://hub.example/{{persona}}");}',
    );
});

const card = (name: string): hubType => ({
    id: name.toLowerCase().replace(" ", "-"),
    name,
    desc: "",
    download: "0",
    img: "",
    tags: [],
    viewScreen: "none",
    hasLore: true,
    hasEmotion: true,
    hasAsset: true,
    hot: 0,
    license: "",
    type: "normal",
});
function button(target: HTMLElement, label: string) {
    return [...target.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
}

it("keeps the newest listing when an older request answers later", async () => {
    const { target, fetch } = await mountListing([card("Copper Kite")]);
    const answers: ((response: Response) => void)[] = [];
    fetch.mockImplementation(() => new Promise((resolve) => answers.push(resolve)));
    button(target, language.trending)!.click();
    button(target, language.downloads)!.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(answers).toHaveLength(2);

    answers[1](Response.json([card("Silver Fox")]));
    await vi.advanceTimersByTimeAsync(0);
    answers[0](Response.json([card("Amber Owl")]));
    await vi.advanceTimersByTimeAsync(0);

    expect(target.textContent).toContain("Silver Fox");
    expect(target.textContent).not.toContain("Amber Owl");
});

it("starts from the first page when NSFW is toggled", async () => {
    const { target, fetch } = await mountListing([]);
    fetch.mockImplementation(async () => Response.json([]));
    button(target, language.trending)!.click();
    flushSync();
    target.querySelector<HTMLButtonElement>("button:has(.lucide-arrow-right)")!.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(button(target, "2")).toBeDefined();

    button(target, "NSFW")!.click();
    await vi.advanceTimersByTimeAsync(0);
    const query = decodeURIComponent(String(fetch.mock.lastCall![0]));
    expect(query).toContain("nsfw==true");
    expect(query).toContain("page==0");
    expect(button(target, "1")).toBeDefined();
});

describe("the Realm menu", () => {
    const importLabel = "Import Character from URL or ID";

    async function openMenu() {
        const { target } = await mountListing([]);
        target.querySelector<HTMLButtonElement>("button:has(.lucide-menu)")!.click();
        flushSync();
        return target;
    }

    it("stays open for a press inside its card and closes for one on the backdrop", async () => {
        const target = await openMenu();
        const heading = target.querySelector("h1")!;
        press(heading);
        flushSync();
        expect(button(target, importLabel)).toBeDefined();

        press(heading.closest('[role="button"]')!);
        flushSync();
        expect(button(target, importLabel)).toBeUndefined();
    });

    it.each([
        { title: "nothing for a cancelled prompt", input: "", ids: [], errors: 0 },
        { title: "nothing for a blank value", input: "   ", ids: [], errors: 0 },
        { title: "nothing but an error for an invalid URL", input: "http://", ids: [], errors: 1 },
        {
            title: "the character of a Realm link",
            input: "https://realm.example/character/copper-kite",
            ids: ["copper-kite"],
            errors: 0,
        },
        { title: "the character of an id", input: "copper-kite", ids: ["copper-kite"], errors: 0 },
    ])("imports $title", async ({ input, ids, errors }) => {
        // A download that stays pending shows no dialog of its own.
        vi.mocked(prepareRealmImport)
            .mockReset()
            .mockReturnValue(new Promise(() => {}));
        vi.mocked(alertError).mockReset();
        vi.mocked(alertInput).mockResolvedValueOnce(input);
        const target = await openMenu();
        button(target, importLabel)!.click();
        await vi.advanceTimersByTimeAsync(0);
        expect(vi.mocked(prepareRealmImport).mock.calls.map(([id]) => id)).toEqual(ids);
        expect(alertError).toHaveBeenCalledTimes(errors);
    });
});

describe("the character popup", () => {
    async function openPopup() {
        settings.ui.hideAllImages = true;
        const { target } = await mountListing([card("Copper Kite")]);
        [...target.querySelectorAll("span")].find((span) => span.textContent === "Copper Kite")!.click();
        flushSync();
        await vi.dynamicImportSettled();
        await vi.advanceTimersByTimeAsync(0);
        const backdrop = button(target, "Chat")!.closest<HTMLElement>('[role="button"]')!;
        return { target, backdrop, panel: backdrop.firstElementChild! };
    }
    const isOpen = (target: HTMLElement) => button(target, "Chat") !== undefined;

    it("stays open for a press on its card or one dragged out of it, and closes for one on the backdrop", async () => {
        const { target, backdrop, panel } = await openPopup();
        press(panel);
        flushSync();
        expect(isOpen(target)).toBe(true);
        press(panel, backdrop);
        flushSync();
        expect(isOpen(target)).toBe(true);
        press(backdrop);
        flushSync();
        expect(isOpen(target)).toBe(false);
    });

    it.each([
        { badge: "emotion images", icon: "smile" },
        { badge: "additional Assets", icon: "image" },
        { badge: "lorebook", icon: "book" },
    ])("stays open while the $badge badge shows its notice", async ({ badge, icon }) => {
        vi.mocked(alertNormal).mockReset();
        const { target, panel } = await openPopup();
        press(panel.querySelector(`button:has(.lucide-${icon})`)!);
        flushSync();
        expect(alertNormal).toHaveBeenCalledExactlyOnceWith(`This character includes ${badge}`);
        expect(isOpen(target)).toBe(true);
    });
});
