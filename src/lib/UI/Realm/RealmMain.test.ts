// @vitest-environment happy-dom

import { flushSync, mount, tick, unmount } from "svelte";
import { expect, it, vi } from "vitest";

vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());
vi.mock("src/ts/stores.svelte", async () => (await import("src/ts/tests/storesMock")).createStoresMock());
vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());

import RealmMain from "./RealmMain.svelte";
import * as cards from "src/ts/characterCards";
import { language } from "src/lang";
import { settings } from "src/ts/storage/settingsViews.svelte";
import { installFlatDatabase } from "src/ts/storage/tests/installFlatDatabase";
import { REALM_TERMS_VERSION } from "src/ts/realmTerms";

it("renders sanitized hub HTML on the first listing and updates it on later listings", async () => {
    const additionalHTML = `<section id="realm-extra" onclick="alert(1)">
            <h2>Community <em>notice</em></h2>
            <img alt="Banner" src="data:image/png;base64,AQID" onerror="alert(2)">
            <a id="unsafe-link" href="javascript:alert(3)" onmouseover="alert(4)">Unsafe link</a>
            <a id="safe-link" href="https://example.org/community">Read more</a>
            <script>globalThis.realmInjected = true</script>
        </section>`;
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json({ cards: [], additionalHTML }));
    const listing = vi.spyOn(cards, "getRisuHub");
    installFlatDatabase({ characters: [], realmTermsAccepted: REALM_TERMS_VERSION });
    const target = document.createElement("div");
    document.body.appendChild(target);
    const component = mount(RealmMain, { target });
    try {
        flushSync();
        await tick();
        await listing.mock.results[0].value;
        await tick();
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
            expect([...node.attributes].filter((attribute) => attribute.name.toLowerCase().startsWith("on"))).toEqual(
                [],
            );
        }

        const refresh = [...target.querySelectorAll("button")].find(
            (b) => b.textContent?.trim() === language.trending,
        )!;
        for (const reply of [
            { cards: [], additionalHTML: "<h2>New notice</h2>" },
            { cards: [], additionalHTML: "" },
            [],
        ]) {
            fetch.mockResolvedValueOnce(Response.json(reply));
            refresh.click();
            await listing.mock.results.at(-1)!.value;
            await tick();
            expect(target.querySelector("h2")?.textContent).toBe("New notice");
            expect(target.querySelector("#realm-extra")).toBeNull();
        }
    } finally {
        listing.mockRestore();
        fetch.mockRestore();
        await unmount(component);
        target.remove();
    }
});
