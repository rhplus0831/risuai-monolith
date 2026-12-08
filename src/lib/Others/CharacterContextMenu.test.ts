// @vitest-environment happy-dom

import { flushSync, mount, unmount } from "svelte";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());
vi.mock("src/ts/characters", async () =>
    (await import("src/ts/tests/characterCatalogMock")).createCharacterCatalogMock(),
);
vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());

import { language } from "src/lang";
import { installFlatDatabase } from "src/ts/storage/tests/installFlatDatabase";
import GridCatalog from "./GridCatalog.svelte";

let instance: ReturnType<typeof mount> | undefined;
let target: HTMLDivElement;

afterEach(async () => {
    if (instance) await unmount(instance);
    instance = undefined;
    target?.remove();
});

it("opens the merge dialog for the character whose row menu was used", () => {
    installFlatDatabase({
        characters: [
            { chaId: "existing", name: "Existing guide", type: "character" },
            { chaId: "import", name: "Imported guide", type: "character" },
        ],
    });
    target = document.createElement("div");
    document.body.append(target);
    instance = mount(GridCatalog, { target });
    flushSync();

    target
        .querySelector<HTMLButtonElement>(`[aria-label="${language.characterCatalog.menu}: Imported guide"]`)!
        .click();
    flushSync();
    const menu = target.querySelector('[role="menu"]')!;
    const merge = [...menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
        (item) => item.textContent?.trim() === "Merge into another character…",
    );
    expect(merge).toBeDefined();
    merge!.click();
    flushSync();

    expect(target.querySelector('[role="menu"]')).toBeNull();
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.querySelector("h2")?.textContent).toBe("Merge as a new version");
    expect(dialog?.querySelector("[data-merge-source-name]")?.textContent).toBe("Imported guide");
});
