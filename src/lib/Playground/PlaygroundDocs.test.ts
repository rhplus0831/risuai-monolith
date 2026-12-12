// @vitest-environment happy-dom

import { flushSync, mount, unmount } from "svelte";
import { expect, it, onTestFinished, vi } from "vitest";
import * as cbs from "src/ts/cbs";
import { settings } from "src/ts/storage/settingsViews.svelte";
import { installFlatDatabase } from "src/ts/storage/tests/installFlatDatabase";
import PlaygroundDocs from "./PlaygroundDocs.svelte";

it("filters descriptions across searches and respects changed quote settings", () => {
    installFlatDatabase({ characters: [], customQuotes: false });
    vi.spyOn(cbs, "registerCBS").mockImplementation(({ registerFunction }) => {
        const callback = "doc_only";
        registerFunction({ callback, name: "first", description: "First", alias: [] });
        registerFunction({ callback, name: "second", description: '"Second"', alias: ["match"] });
        registerFunction({ callback, name: "third", description: "Third", alias: ["match"] });
    });
    const target = document.body.appendChild(document.createElement("div"));
    const component = mount(PlaygroundDocs, { target });
    onTestFinished(async () => {
        await unmount(component);
        target.remove();
        vi.restoreAllMocks();
    });
    flushSync();
    const input = target.querySelector("input")!;
    const search = (text: string) => {
        input.value = text;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        flushSync();
        return [...target.querySelectorAll("h3")].map((node) => node.textContent);
    };
    expect(target.querySelector("mark")).toBeNull();
    expect(target.textContent).toContain("“Second”");
    expect(search("MATCH")).toEqual(["second", "third"]);
    expect(search("second")).toEqual(["second"]);
    expect(search("")).toEqual(["first", "second", "third"]);

    settings.ui.customQuotesData = ["«", "»", "‹", "›"];
    settings.ui.customQuotes = true;
    flushSync();
    expect(target.textContent).toContain("«Second»");
});
