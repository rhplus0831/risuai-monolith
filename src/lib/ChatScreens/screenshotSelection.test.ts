import { expect, it } from "vitest";
import {
    screenshotKeyIndex,
    screenshotRowKey,
    screenshotSelectionWindow,
    toggleScreenshotRow,
} from "./screenshotSelection";

function rowElement(index: number, chatId: string) {
    const row = document.createElement("div");
    row.dataset.chatIndex = String(index);
    row.dataset.chatId = chatId;
    return row;
}

const messages = [{ chatId: "m0" }, {}, { chatId: "m2" }, { chatId: "m3" }, { chatId: "m4" }];

it("keys a row by its message id, and a row without one or the greeting by its index", () => {
    expect(screenshotRowKey(rowElement(2, "m2"))).toBe("id:m2");
    expect(screenshotRowKey(rowElement(1, ""))).toBe("#1");
    expect(screenshotRowKey(rowElement(-1, ""))).toBe("#-1");
});

it("keeps an imported id that starts with # apart from an index key", () => {
    const imported = [{ chatId: "#chapter-1" }, { chatId: "#-1" }];
    expect(screenshotRowKey(rowElement(1, "#-1"))).toBe("id:#-1");
    expect(screenshotKeyIndex("id:#chapter-1", imported)).toBe(0);
    expect(screenshotKeyIndex("id:#-1", imported)).toBe(1);
    expect(screenshotKeyIndex("chapter-1", imported)).toBeNull();
    const greeting = screenshotRowKey(rowElement(-1, ""));
    const both = toggleScreenshotRow(new Set([greeting]), screenshotRowKey(rowElement(1, "#-1")));
    expect([...both].map((key) => screenshotKeyIndex(key, imported))).toEqual([-1, 1]);
    expect([...toggleScreenshotRow(both, greeting)]).toEqual(["id:#-1"]);
});

it("toggles a plainly clicked row", () => {
    const once = toggleScreenshotRow(new Set(), "id:m2");
    expect([...once]).toEqual(["id:m2"]);
    expect([...toggleScreenshotRow(once, "id:m2")]).toEqual([]);
});

it("adds every row between the anchor and a range click, in either direction, keeping other selections", () => {
    const ordered = ["id:m4", "id:m3", "id:m2", "#1", "id:m0"];
    const selected = new Set(["id:m4"]);
    expect(toggleScreenshotRow(selected, "#1", { range: true, anchor: "id:m3", ordered })).toEqual(
        new Set(["id:m4", "id:m3", "id:m2", "#1"]),
    );
    expect(toggleScreenshotRow(new Set(["id:m2"]), "id:m3", { range: true, anchor: "id:m0", ordered })).toEqual(
        new Set(["id:m0", "#1", "id:m2", "id:m3"]),
    );
});

it("toggles a range click without an anchor among the rendered rows", () => {
    const ordered = ["id:m4", "id:m3"];
    expect(toggleScreenshotRow(new Set(), "id:m3", { range: true, anchor: null, ordered })).toEqual(new Set(["id:m3"]));
    expect(toggleScreenshotRow(new Set(["id:m3"]), "id:m3", { range: true, anchor: "id:m0", ordered })).toEqual(
        new Set(),
    );
});

it("finds a key's message, the greeting, and no index for a key the chat no longer holds", () => {
    expect(screenshotKeyIndex("id:m3", messages)).toBe(3);
    expect(screenshotKeyIndex("#1", messages)).toBe(1);
    expect(screenshotKeyIndex("#-1", messages)).toBe(-1);
    expect(screenshotKeyIndex("id:gone", messages)).toBeNull();
    expect(screenshotKeyIndex("#9", messages)).toBeNull();
    expect(screenshotKeyIndex("#x", messages)).toBeNull();
    // The message at that index has an id now: the key named a different row.
    expect(screenshotKeyIndex("#2", messages)).toBeNull();
});

it("grows the window to the oldest selected row and never shrinks it", () => {
    const window = (keys: string[], loadPages: number, folded = -1) =>
        screenshotSelectionWindow({ keys, messages, loadPages, folded });
    expect(window(["id:m4", "id:m2"], 2)).toBe(3);
    expect(window(["id:m0"], 2)).toBe(5);
    expect(window(["id:m4"], 4)).toBe(4);
    expect(window(["id:gone"], 2)).toBe(2);
});

it("needs the whole history for the greeting and counts from the fold while folded", () => {
    expect(screenshotSelectionWindow({ keys: ["#-1"], messages, loadPages: 2, folded: -1 })).toBe(5);
    // Folded at 3: rows 3 down to 3 - loadPages render; row 4 is hidden by the fold and adds nothing.
    expect(screenshotSelectionWindow({ keys: ["id:m0"], messages, loadPages: 1, folded: 3 })).toBe(3);
    expect(screenshotSelectionWindow({ keys: ["id:m4"], messages, loadPages: 1, folded: 3 })).toBe(1);
});

it("resolves many selected keys in one pass without scanning messages per key", () => {
    const large = Array.from({ length: 400 }, (_, i) => ({ chatId: `msg-${i}` }));
    let reads = 0;
    const tracked = new Proxy(large, {
        get(target, prop, receiver) {
            if (typeof prop === "string" && /^\d+$/.test(prop)) reads += 1;
            return Reflect.get(target, prop, receiver);
        },
    });
    const keys = Array.from({ length: 200 }, (_, i) => `id:msg-${i * 2}`);
    expect(screenshotSelectionWindow({ keys, messages: tracked, loadPages: 10, folded: -1 })).toBe(400);
    // One linear index build (400 element reads), not K * N (~40,000 reads).
    expect(reads).toBe(400);
});
