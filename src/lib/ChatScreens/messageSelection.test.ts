import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMessageSelectionTracker, messageSelectionSource } from "./messageSelection";

describe("message selection for memos", () => {
    let doc: Document;
    let selection: Pick<Selection, "anchorNode" | "focusNode" | "isCollapsed" | "toString"> | null;
    let tracker: ReturnType<typeof createMessageSelectionTracker>;
    let now: number;
    let start: Node;
    let end: Node;
    let other: Node;
    let outside: Node;

    function select(anchorNode: Node, focusNode: Node, text: string, isCollapsed = false) {
        const serialize = vi.fn(() => text);
        selection = { anchorNode, focusNode, isCollapsed, toString: serialize };
        doc.dispatchEvent(new Event("selectionchange"));
        return serialize;
    }

    beforeEach(() => {
        now = 1_000;
        selection = null;
        doc = document.implementation.createHTMLDocument();
        doc.body.innerHTML = `<div data-memo-source="first"><b>Remember</b><i> this</i></div>
            <div data-memo-source="second">Another reply</div><p>Outside the messages</p>`;
        start = doc.querySelector("b")!.firstChild!;
        end = doc.querySelector("i")!.firstChild!;
        other = doc.querySelector('[data-memo-source="second"]')!.firstChild!;
        outside = doc.querySelector("p")!.firstChild!;
        vi.spyOn(doc, "getSelection").mockImplementation(() => selection as Selection | null);
        tracker = createMessageSelectionTracker({ document: doc, now: () => now });
    });

    afterEach(() => {
        tracker.dispose();
        vi.restoreAllMocks();
    });

    it("returns a selection inside one message body only once", () => {
        expect(tracker.take("first")).toBe("");
        select(start, end, "Remember this");
        select(start, end, "");
        expect(tracker.take("first")).toBe("Remember this");
        expect(tracker.take("first")).toBe("");
    });

    it.each(["spans two messages", "is outside a message body"])(
        "replaces an older record when a selection %s",
        (location) => {
            select(start, end, "Remember this");
            const serialize =
                location === "spans two messages"
                    ? select(start, other, "Remember this Another reply")
                    : select(outside, outside, "Outside the messages");
            expect(serialize).not.toHaveBeenCalled();
            expect(tracker.take("first")).toBe("");
            expect(tracker.take("second")).toBe("");
        },
    );

    it("keeps a collapsed selection without extending its ten-second lifetime", () => {
        select(start, end, "Remember this");
        now += 9_000;
        select(end, end, "", true);
        expect(tracker.take("first")).toBe("Remember this");

        select(start, end, "Remember this");
        now += 9_000;
        select(end, end, "", true);
        now += 1_001;
        expect(tracker.take("first")).toBe("");
    });

    it("uses the last observed selection time and expires after ten seconds", () => {
        select(start, end, "Remember this");
        now += 9_000;
        select(start, end, "Remember this");
        now += 9_000;
        expect(tracker.take("first")).toBe("Remember this");

        select(start, end, "Remember this");
        now += 10_001;
        expect(tracker.take("first")).toBe("");
    });

    it("does not use a record for another message", () => {
        select(start, end, "Remember this");
        expect(tracker.take("second")).toBe("");
        expect(tracker.take("first")).toBe("Remember this");
    });

    it("keeps a selection for its chat when a branch shares the message ID", () => {
        const source = messageSelectionSource({ chaId: "c", chatId: "original" }, "first");
        const branch = messageSelectionSource({ chaId: "c", chatId: "branch" }, "first");
        doc.querySelector('[data-memo-source="first"]')!.setAttribute("data-memo-source", source);
        select(start, end, "Remember this");

        expect(tracker.take(branch)).toBe("");
        expect(tracker.take(source)).toBe("Remember this");
        expect(tracker.take(source)).toBe("");
    });

    it("cuts memo text to 10,000 UTF-16 code units", () => {
        const expected = "😀".repeat(5_000);
        select(start, end, expected + "tail");
        const text = tracker.take("first");
        expect(text).toHaveLength(10_000);
        expect(text).toBe(expected);
    });
});
