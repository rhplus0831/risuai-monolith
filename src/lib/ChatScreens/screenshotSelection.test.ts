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
    expect(screenshotRowKey(rowElement(2, "m2"))).toBe("m2");
    expect(screenshotRowKey(rowElement(1, ""))).toBe("#1");
    expect(screenshotRowKey(rowElement(-1, ""))).toBe("#-1");
});

it("toggles a plainly clicked row", () => {
    const once = toggleScreenshotRow(new Set(), "m2");
    expect([...once]).toEqual(["m2"]);
    expect([...toggleScreenshotRow(once, "m2")]).toEqual([]);
});

it("adds every row between the anchor and a range click, in either direction, keeping other selections", () => {
    const ordered = ["m4", "m3", "m2", "#1", "m0"];
    const selected = new Set(["m4"]);
    expect(toggleScreenshotRow(selected, "#1", { range: true, anchor: "m3", ordered })).toEqual(
        new Set(["m4", "m3", "m2", "#1"]),
    );
    expect(toggleScreenshotRow(new Set(["m2"]), "m3", { range: true, anchor: "m0", ordered })).toEqual(
        new Set(["m0", "#1", "m2", "m3"]),
    );
});

it("toggles a range click without an anchor among the rendered rows", () => {
    const ordered = ["m4", "m3"];
    expect(toggleScreenshotRow(new Set(), "m3", { range: true, anchor: null, ordered })).toEqual(new Set(["m3"]));
    expect(toggleScreenshotRow(new Set(["m3"]), "m3", { range: true, anchor: "m0", ordered })).toEqual(new Set());
});

it("finds a key's message, the greeting, and no index for a key the chat no longer holds", () => {
    expect(screenshotKeyIndex("m3", messages)).toBe(3);
    expect(screenshotKeyIndex("#1", messages)).toBe(1);
    expect(screenshotKeyIndex("#-1", messages)).toBe(-1);
    expect(screenshotKeyIndex("gone", messages)).toBeNull();
    expect(screenshotKeyIndex("#9", messages)).toBeNull();
    expect(screenshotKeyIndex("#x", messages)).toBeNull();
    // The message at that index has an id now: the key named a different row.
    expect(screenshotKeyIndex("#2", messages)).toBeNull();
});

it("grows the window to the oldest selected row and never shrinks it", () => {
    const window = (keys: string[], loadPages: number, folded = -1) =>
        screenshotSelectionWindow({ keys, messages, loadPages, folded });
    expect(window(["m4", "m2"], 2)).toBe(3);
    expect(window(["m0"], 2)).toBe(5);
    expect(window(["m4"], 4)).toBe(4);
    expect(window(["gone"], 2)).toBe(2);
});

it("needs the whole history for the greeting and counts from the fold while folded", () => {
    expect(screenshotSelectionWindow({ keys: ["#-1"], messages, loadPages: 2, folded: -1 })).toBe(5);
    // Folded at 3: rows 3 down to 3 - loadPages render; row 4 is hidden by the fold and adds nothing.
    expect(screenshotSelectionWindow({ keys: ["m0"], messages, loadPages: 1, folded: 3 })).toBe(3);
    expect(screenshotSelectionWindow({ keys: ["m4"], messages, loadPages: 1, folded: 3 })).toBe(1);
});
