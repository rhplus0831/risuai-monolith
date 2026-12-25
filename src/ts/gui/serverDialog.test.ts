// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { language } from "src/lang";
import { defaultColorScheme } from "../../../shared/colorScheme.ts";
import { settings } from "../storage/settingsViews.svelte";
import { installFlatDatabase } from "../storage/tests/installFlatDatabase";
import { askAboutServers, closeServerDialog } from "./serverDialog";
import { shownServerDialog } from "./tests/shownServerDialog";

const question = {
    title: "Load from these servers?",
    warning: "They see your address.",
    servers: [
        { server: "a.example", href: "https://a.example/a.png?p=%ED%8E%98" },
        { server: "b.example", href: "https://b.example/%zz<b>" },
    ],
    choose: true,
    agree: "Load these",
};
let answer: string[] | undefined | "none yet";
function open(changes: Partial<typeof question> = {}) {
    answer = "none yet";
    void askAboutServers({ ...question, ...changes }).then((servers) => (answer = servers));
    return shownServerDialog()!;
}
const button = (label: string) =>
    [...shownServerDialog()!.querySelectorAll("button")].find((element) => element.textContent === label)!;
const settle = () => vi.advanceTimersByTimeAsync(0);
/** Presses and releases with a pointer, `held` milliseconds apart. */
async function press(target: HTMLElement, held = 0) {
    target.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, composed: true }));
    await vi.advanceTimersByTimeAsync(held);
    target.dispatchEvent(new PointerEvent("click", { bubbles: true, composed: true, detail: 1 }));
    await settle();
}

beforeEach(() => {
    vi.useFakeTimers();
    installFlatDatabase({ characters: [] });
});
afterEach(() => {
    closeServerDialog();
    vi.useRealTimers();
});

it("shows each server with a readable example, and answers with the ticked ones", async () => {
    const dialog = open();
    expect(dialog.open).toBe(true);
    expect(dialog.querySelector("h1")!.textContent).toBe(question.title);
    expect(dialog.textContent).toContain(question.warning);
    expect([...dialog.querySelectorAll("label")].map((label) => label.textContent)).toEqual(["a.example", "b.example"]);
    expect(dialog.textContent).toContain("https://a.example/a.png?p=페");
    expect(dialog.textContent).toContain("https://b.example/%zz<b>");
    vi.advanceTimersByTime(1000);
    dialog.querySelectorAll("input")[1].click();
    await press(button(question.agree));
    expect(answer).toEqual(["a.example"]);
    expect(document.documentElement.children).toHaveLength(2);
});

it("does not load with nothing ticked, and shows it on the button", async () => {
    const dialog = open();
    vi.advanceTimersByTime(1000);
    expect(button(question.agree).getAttribute("aria-disabled")).toBe("false");
    for (const box of dialog.querySelectorAll("input")) box.click();
    expect(button(question.agree).getAttribute("aria-disabled")).toBe("true");
    await press(button(question.agree));
    expect(answer).toBe("none yet");
});

it("takes the one server without a check box where there is nothing to choose", async () => {
    const dialog = open({ servers: question.servers.slice(0, 1), choose: false });
    expect(dialog.querySelector("input")).toBeNull();
    vi.advanceTimersByTime(1000);
    await press(button(question.agree));
    expect(answer).toEqual(["a.example"]);
});

// Content of a card can ask for a double tap, or for one that is held.
it("takes a press only once the dialog was in sight for a while without one", async () => {
    open();
    const load = button(question.agree);
    for (const pause of [0, 300, 600]) {
        await vi.advanceTimersByTimeAsync(pause);
        expect(load.getAttribute("aria-disabled")).toBe("true");
        await press(load);
        expect(answer).toBe("none yet");
    }
    await press(load, 5000);
    expect(answer).toBe("none yet");
    load.click();
    await settle();
    expect(answer).toEqual(["a.example", "b.example"]);
});

it("takes a click without a pointer, from a key or a screen reader, after an early press that became a scroll", async () => {
    const list = open().querySelector("ul")!;
    for (const type of ["pointerdown", "pointercancel"])
        list.dispatchEvent(new PointerEvent(type, { bubbles: true, composed: true }));
    await vi.advanceTimersByTimeAsync(600);
    button(question.agree).click();
    await vi.advanceTimersByTimeAsync(600);
    expect(answer).toBe("none yet");
    await vi.advanceTimersByTimeAsync(200);
    button(question.agree).click();
    await settle();
    expect(answer).toEqual(["a.example", "b.example"]);
});

it("waits anew when the page stood still, because it hands over a tap from then only afterwards", async () => {
    open();
    await vi.advanceTimersByTimeAsync(100);
    const now = performance.now();
    const clock = vi.spyOn(performance, "now").mockReturnValue(now + 2000);
    await vi.advanceTimersByTimeAsync(700);
    clock.mockRestore();
    await press(button(question.agree));
    expect(answer).toBe("none yet");
    await vi.advanceTimersByTimeAsync(800);
    await press(button(question.agree));
    expect(answer).toEqual(["a.example", "b.example"]);
});

it("counts from the moment the browser draws it", async () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (frame: FrameRequestCallback) => frames.push(frame));
    try {
        open();
        await vi.advanceTimersByTimeAsync(5000);
        await press(button(question.agree));
        expect(answer).toBe("none yet");
        while (frames.length > 0) frames.shift()!(0);
        await vi.advanceTimersByTimeAsync(800);
        await press(button(question.agree));
        expect(answer).toEqual(["a.example", "b.example"]);
    } finally {
        vi.unstubAllGlobals();
    }
});

it.each([
    ["Cancel", () => button(language.cancel).click()],
    // Escape and the back gesture: the browser closes the dialog by itself.
    ["the browser", () => shownServerDialog()!.close()],
    ["a chat that leaves the screen", closeServerDialog],
    ["another question", () => void askAboutServers(question)],
])("ends without an answer through %s", async (_name, close) => {
    const dialog = open();
    expect(dialog.getRootNode()).toHaveProperty("activeElement.textContent", language.cancel);
    close();
    await settle();
    expect(answer).toBeUndefined();
    expect(dialog.isConnected).toBe(false);
});

// The zoom of the page reaches the top layer in every browser, its filter in Firefox. Without a fixed value, an
// animation, a delayed transition or a rule for `:focus-within` could bring either in after the dialog opened.
it("undoes the filter and the zoom of the page and keeps both as they are while it is open", () => {
    const page = document.documentElement;
    page.style.zoom = "4";
    const { host } = open().getRootNode() as ShadowRoot;
    for (const fixed of ["animation: none", "transition: none", "filter: none", "zoom: 4"])
        expect(page.style.cssText).toContain(`${fixed} !important`);
    expect(host.getAttribute("style")).toContain("zoom: 0.25 !important");
    closeServerDialog();
    expect(page.style.cssText).toBe("zoom: 4;");
    page.style.zoom = "";
});

// WebKit (Safari) looks for the dialog's generic fonts among those of the page first.
it("switches off style sheets with a font of its own names while it is open", () => {
    const sheets = ["Mine", "'system-ui'", "Arial", "-webkit-sans-serif", "sans-serif-like"].map((family) => {
        const style = document.head.appendChild(document.createElement("style"));
        return { family, style, sheet: style.sheet! };
    });
    sheets[0].sheet.disabled = true;
    const fonts = vi.fn(() => sheets.filter(({ sheet }) => !sheet.disabled));
    Object.defineProperty(document, "fonts", { configurable: true, get: fonts });
    const off = () => sheets.filter(({ sheet }) => sheet.disabled).map(({ family }) => family);
    open();
    expect(off()).toEqual(["Mine", "'system-ui'", "-webkit-sans-serif"]);
    closeServerDialog();
    expect(off()).toEqual(["Mine"]);
    Reflect.deleteProperty(document, "fonts");
    for (const { style } of sheets) style.remove();
});

it("opens in the browser's top layer, above everything that a card can draw", () => {
    const showModal = vi.spyOn(HTMLDialogElement.prototype, "showModal");
    const dialog = open();
    expect(showModal.mock.instances).toEqual([dialog]);
    showModal.mockRestore();
});

it("takes nothing from the page: no style, variable, own font or other name that its CSS can define", () => {
    settings.ui.colorScheme = {
        ...defaultColorScheme,
        darkbg: "#11223300",
        textcolor: "#ABCDEF",
    };
    const dialog = open();
    const { host } = dialog.getRootNode() as ShadowRoot;
    expect(host.shadowRoot).toBeNull();
    expect(host.getAttribute("style")).toBe(
        "all: initial !important; direction: ltr !important; unicode-bidi: isolate !important; zoom: 1 !important;",
    );
    const css = dialog.previousElementSibling!.textContent!;
    expect(css).toMatch(/background: #112233;\s*color: #ABCDEF;/);
    expect(css.match(/font[^;]*;/g)!.join(" ")).not.toMatch(/["']/);
    expect(css).toMatch(/ system-ui, sans-serif;/);
    expect(css).not.toMatch(/--|var\(|url\(|@|animation|transition|counter|rem\b/);
    expect(dialog.outerHTML).not.toMatch(/\s(?:style|class)=/);

    // A page variable could change with a card's style sheet, so a scheme that needs one gives way as a whole.
    settings.ui.colorScheme = { ...defaultColorScheme, darkbg: "var(--x)", textcolor: "#000000" };
    expect(open().previousElementSibling!.textContent).toContain(
        `background: ${defaultColorScheme.darkbg}; color: ${defaultColorScheme.textcolor};`,
    );
});
