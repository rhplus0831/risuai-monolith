// @vitest-environment happy-dom
import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeEach, expect, it } from "vitest";
import { language } from "src/lang";
import { closeRemoteMedia } from "src/ts/parser/remoteMedia";
import { mediaGate, openMedia } from "src/ts/parser/remoteMediaTrust.svelte";
import { findCharacter, updateCharacter } from "src/ts/storage/characterStore.svelte";
import { settings } from "src/ts/storage/settingsViews.svelte";
import { installFlatDatabase } from "src/ts/storage/tests/installFlatDatabase";
import RemoteMediaBanner from "./RemoteMediaBanner.svelte";

let target: HTMLElement;
let instance: ReturnType<typeof mount>;
let shown: { root: HTMLElement; end: () => void }[];

beforeEach(() => {
    installFlatDatabase({
        characters: [
            { type: "character", chaId: "card", name: "Card" },
            { type: "character", chaId: "other", name: "Other" },
        ],
    });
    shown = [];
    target = document.createElement("div");
    document.body.append(target);
    instance = mount(RemoteMediaBanner, { target, props: { chaId: "card" } });
    flushSync();
});
afterEach(async () => {
    for (const { root, end } of shown) {
        end();
        root.remove();
    }
    await unmount(instance);
    target.remove();
    settings.ui.allowedCssImportHosts = [];
});

/** Puts pictures of `servers` on screen in a chat of `chaId`, as its message rows do. */
function show(chaId: string, ...servers: string[]) {
    const { body } = new DOMParser().parseFromString(
        servers.map((server) => `<img src="https://${server}/a.png?p=%ED%8E%98">`).join(""),
        "text/html",
    );
    closeRemoteMedia(body, () => false);
    const root = document.createElement("div");
    root.innerHTML = body.innerHTML;
    document.body.append(root);
    const row = { root, end: openMedia(root, mediaGate(chaId)) };
    shown.push(row);
    flushSync();
    return row;
}
const asked = () => [...target.querySelectorAll("li label")].map((label) => label.textContent.trim());
const answers = (chaId = "card") => $state.snapshot(findCharacter(chaId)?.remoteMedia);
function click(label: string) {
    const button = [...target.querySelectorAll("button")].find((element) => element.textContent.trim() === label);
    button!.click();
    flushSync();
}

it("lists the servers of its own card once, with a readable example, and stores what was ticked", () => {
    expect(target.querySelector('[role="region"]')).toBeNull();
    show("card", "a.example", "b.example");
    show("card", "a.example");
    show("other", "c.example");
    expect(asked()).toEqual(["a.example", "b.example"]);
    expect(target.textContent).toContain(language.remoteMedia.warning);
    expect(target.textContent).toContain("https://a.example/a.png?p=페");

    target.querySelectorAll("input")[1].click();
    flushSync();
    click(language.remoteMedia.load);
    expect(answers()).toEqual({ allowed: ["a.example"], refused: ["b.example"] });
    expect(answers("other")).toBeUndefined();
    expect(mediaGate("card").mayLoad({ server: "a.example", href: "https://a.example/", imported: false })).toBe(true);
    expect(mediaGate("other").mayLoad({ server: "a.example", href: "https://a.example/", imported: false })).toBe(
        false,
    );
});

it("asks about a new server, but no more once nothing may load", () => {
    show("card", "a.example");
    click(language.remoteMedia.load);
    show("card", "b.example");
    expect(asked()).toEqual(["b.example"]);
    click(language.remoteMedia.refuse);
    expect(answers()).toEqual({ allowed: ["a.example"], refused: ["b.example"], quiet: true });
    show("card", "c.example");
    expect(target.querySelector('[role="region"]')).toBeNull();
});

it("asks about one server again when its closed picture is tapped", () => {
    updateCharacter("card", { remoteMedia: { allowed: [], refused: ["a.example"], quiet: true } });
    const { root } = show("card", "a.example", "b.example");
    expect(asked()).toEqual([]);
    const picture = root.querySelectorAll("img")[1];
    expect(picture.title).toBe(language.remoteMedia.notLoaded.replace("{host}", "b.example"));
    picture.click();
    flushSync();
    expect(asked()).toEqual(["b.example"]);
    click(language.remoteMedia.load);
    expect(answers()).toEqual({ allowed: ["b.example"], refused: ["a.example"], quiet: true });
    expect(asked()).toEqual([]);
});

it("offers a server that was left out before again when its picture is tapped", () => {
    const { root } = show("card", "a.example", "b.example");
    target.querySelectorAll("input")[1].click();
    flushSync();
    click(language.remoteMedia.load);
    root.querySelectorAll("img")[1].click();
    flushSync();
    expect(asked()).toEqual(["b.example"]);
    expect(target.querySelector("input")!.checked).toBe(true);
    click(language.remoteMedia.load);
    expect(answers()).toEqual({ allowed: ["a.example", "b.example"], refused: [] });
});

it("no longer asks about what left the screen, or what another device answered", () => {
    const row = show("card", "a.example");
    show("card", "b.example");
    row.end();
    flushSync();
    expect(asked()).toEqual(["b.example"]);
    updateCharacter("card", { remoteMedia: { allowed: ["b.example"], refused: [] } });
    // The row with it opens on the same answer, and leaves the question with it.
    shown[1].end();
    shown[1].end = openMedia(shown[1].root, mediaGate("card"));
    flushSync();
    expect(shown[1].root.querySelector("img")!.src).toBe("https://b.example/a.png?p=%ED%8E%98");
    expect(target.querySelector('[role="region"]')).toBeNull();
});

it("never asks about a server that is approved for style sheets", () => {
    settings.ui.allowedCssImportHosts = ["a.example"];
    const { root } = show("card", "a.example");
    expect(root.querySelector("img")!.src).toBe("https://a.example/a.png?p=%ED%8E%98");
    expect(target.querySelector('[role="region"]')).toBeNull();
});
