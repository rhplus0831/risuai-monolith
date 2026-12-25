// @vitest-environment happy-dom
import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { language } from "src/lang";
import { closeRemoteMedia } from "src/ts/parser/remoteMedia";
import { mediaGate, openMedia } from "src/ts/parser/remoteMediaTrust.svelte";
import { findCharacter, updateCharacter } from "src/ts/storage/characterStore.svelte";
import { settings } from "src/ts/storage/settingsViews.svelte";
import { installFlatDatabase } from "src/ts/storage/tests/installFlatDatabase";
import { shownServerDialog } from "src/ts/gui/tests/shownServerDialog";
import RemoteMediaBanner from "./RemoteMediaBanner.svelte";

let target: HTMLElement;
let instance: ReturnType<typeof mount>;
let shown: { root: HTMLElement; end: () => void }[];

beforeEach(() => {
    vi.useFakeTimers();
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
    vi.useRealTimers();
    vi.restoreAllMocks();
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
const servers = () => [...(shownServerDialog()?.querySelectorAll("label") ?? [])].map((label) => label.textContent);
/** What the dialog lists; the bar itself names no server. */
async function asked() {
    if (!target.querySelector('[role="region"]')) return [];
    click(language.remoteMedia.choose);
    const listed = servers();
    await answer(language.cancel);
    return listed;
}
/** Presses a button of the dialog that has been in sight for a second. */
async function answer(label: string) {
    vi.advanceTimersByTime(1000);
    [...shownServerDialog()!.querySelectorAll("button")].find((button) => button.textContent === label)!.click();
    await vi.advanceTimersByTimeAsync(0);
    flushSync();
}
const answers = (chaId = "card") => $state.snapshot(findCharacter(chaId)?.remoteMedia);
function click(label: string) {
    const button = [...target.querySelectorAll("button")].find((element) => element.textContent.trim() === label);
    button!.click();
    flushSync();
}

it("allows no server by itself, whatever is pressed: a card can cover the bar or change its words", () => {
    show("card", "a.example");
    for (const button of target.querySelectorAll("button")) button.click();
    flushSync();
    expect(answers()?.allowed ?? []).toEqual([]);
});

it("lists the servers of its own card once, with a readable example, and stores what was ticked", async () => {
    expect(target.querySelector('[role="region"]')).toBeNull();
    show("card", "a.example", "b.example");
    show("card", "a.example");
    show("other", "c.example");
    click(language.remoteMedia.choose);
    expect(target.textContent).not.toContain("a.example");
    expect(servers()).toEqual(["a.example", "b.example"]);
    expect(shownServerDialog()!.textContent).toContain(language.remoteMedia.warning);
    expect(shownServerDialog()!.textContent).toContain("https://a.example/a.png?p=페");

    shownServerDialog()!.querySelectorAll("input")[1].click();
    await answer(language.remoteMedia.load);
    expect(answers()).toEqual({ allowed: ["a.example"], refused: ["b.example"] });
    expect(target.querySelector('[role="region"]')).toBeNull();
    expect(answers("other")).toBeUndefined();
    expect(mediaGate("card").mayLoad({ server: "a.example", href: "https://a.example/", imported: false })).toBe(true);
    expect(mediaGate("other").mayLoad({ server: "a.example", href: "https://a.example/", imported: false })).toBe(
        false,
    );
});

it("asks about a new server, but no more once nothing may load", async () => {
    show("card", "a.example");
    click(language.remoteMedia.choose);
    // The answer covers what the dialog lists. What comes meanwhile is asked about next.
    show("card", "b.example");
    await answer(language.remoteMedia.load);
    expect(answers()).toEqual({ allowed: ["a.example"], refused: [] });
    expect(await asked()).toEqual(["b.example"]);
    click(language.remoteMedia.refuse);
    expect(answers()).toEqual({ allowed: ["a.example"], refused: ["b.example"], quiet: true });
    show("card", "c.example");
    expect(target.querySelector('[role="region"]')).toBeNull();
});

// With more, the oldest answers are forgotten, and the question would come back after every answer.
it.each([
    { count: 100, then: ["new.example"] },
    { count: 101, then: [] },
])("asks once about $count servers, and then about a new one only if the list has room", async ({ count, then }) => {
    const all = Array.from({ length: count }, (_, i) => `s${i}.example`);
    const row = show("card", ...all);
    click(language.remoteMedia.choose);
    await answer(language.remoteMedia.load);
    expect(answers()!.allowed).toHaveLength(100);
    // The answer opens the row anew.
    row.end();
    const { root } = show("card", ...all);
    expect(await asked()).toEqual([]);
    show("card", "new.example");
    expect(await asked()).toEqual(then);
    // A tap on a picture that is still closed asks in any case.
    root.querySelector<HTMLImageElement>("img[title]")?.click();
    flushSync();
    expect(await asked()).toEqual(count > 100 ? ["s0.example"] : then);
});

it("asks about one server again when its closed picture is tapped", async () => {
    updateCharacter("card", { remoteMedia: { allowed: [], refused: ["a.example"], quiet: true } });
    const { root } = show("card", "a.example", "b.example");
    expect(await asked()).toEqual([]);
    const picture = root.querySelectorAll("img")[1];
    expect(picture.title).toBe(language.remoteMedia.notLoaded.replace("{host}", "b.example"));
    picture.click();
    flushSync();
    expect(await asked()).toEqual(["b.example"]);
    click(language.remoteMedia.choose);
    await answer(language.remoteMedia.load);
    expect(answers()).toEqual({ allowed: ["b.example"], refused: ["a.example"], quiet: true });
    expect(await asked()).toEqual([]);
});

it("offers a server that was left out before again when its picture is tapped", async () => {
    const { root } = show("card", "a.example", "b.example");
    click(language.remoteMedia.choose);
    shownServerDialog()!.querySelectorAll("input")[1].click();
    await answer(language.remoteMedia.load);
    root.querySelectorAll("img")[1].click();
    flushSync();
    click(language.remoteMedia.choose);
    expect(servers()).toEqual(["b.example"]);
    expect(shownServerDialog()!.querySelector("input")!.checked).toBe(true);
    await answer(language.remoteMedia.load);
    expect(answers()).toEqual({ allowed: ["a.example", "b.example"], refused: [] });
});

it("no longer asks about what left the screen, or what another device answered", async () => {
    const row = show("card", "a.example");
    show("card", "b.example");
    row.end();
    flushSync();
    expect(await asked()).toEqual(["b.example"]);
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

// The screen reads the owner from an object that is made anew, for example, when another device adds a chat.
it("keeps the dialog open when the same owner is read anew", async () => {
    let chat = $state.raw({ chaId: "card" });
    await unmount(instance);
    instance = mount(RemoteMediaBanner, {
        target,
        props: {
            get chaId() {
                return chat.chaId;
            },
        },
    });
    show("card", "a.example");
    click(language.remoteMedia.choose);
    chat = { ...chat };
    flushSync();
    expect(servers()).toEqual(["a.example"]);
});

it("closes the dialog without an answer when another character's chat takes its place", async () => {
    const props = $state({ chaId: "card" });
    await unmount(instance);
    instance = mount(RemoteMediaBanner, { target, props });
    for (const leave of [() => (props.chaId = "other"), () => unmount(instance)]) {
        props.chaId = "card";
        show("card", "a.example");
        click(language.remoteMedia.choose);
        expect(servers()).toEqual(["a.example"]);
        void leave();
        flushSync();
        expect(shownServerDialog()).toBeUndefined();
        await vi.advanceTimersByTimeAsync(1000);
        expect(answers()).toBeUndefined();
    }
    instance = mount(RemoteMediaBanner, { target, props });
});
