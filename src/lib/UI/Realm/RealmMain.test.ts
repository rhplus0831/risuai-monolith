// @vitest-environment happy-dom

import { flushSync, mount, tick, unmount } from "svelte";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";

vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());
vi.mock("src/ts/stores.svelte", async () => (await import("src/ts/tests/storesMock")).createStoresMock());
vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());

import RealmMain from "./RealmMain.svelte";
import { hubAdditionalHTML } from "src/ts/characterCards";
import { language } from "src/lang";
import { settings } from "src/ts/storage/settingsViews.svelte";
import { installFlatDatabase } from "src/ts/storage/tests/installFlatDatabase";
import { REALM_TERMS_VERSION } from "src/ts/realmTerms";
import { allowCssImportHost, removeCssImportHost } from "src/ts/parser/cssImportTrust.svelte";

beforeEach(() => {
    installFlatDatabase({ characters: [], realmTermsAccepted: REALM_TERMS_VERSION });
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
