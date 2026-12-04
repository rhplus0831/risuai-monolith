import { expect, it } from "vitest";
import { clampTurnNumber, computeStepTarget, findVisibleMessageIndex } from "./chatNav";

it("finds the visible message nearest the viewport top, including a clipped greeting", () => {
    const scroller = document.createElement("div");
    scroller.getBoundingClientRect = () => new DOMRect(0, 100, 100, 100);
    document.body.append(scroller);
    try {
        const row = (index: string, top: number, height: number) => {
            const node = document.createElement("div");
            node.dataset.chatIndex = index;
            node.getBoundingClientRect = () => new DOMRect(0, top, 100, height);
            scroller.append(node);
            return node;
        };
        row("7", 200, 30);
        row("6", 80, 20);
        row("5", 140, 30);
        const greeting = row("-1", 95, 30);
        const tied = row("4", 105, 20);
        row("-2", 100, 20);
        row("1.5", 100, 20);
        row("2", 100, 0);
        expect(findVisibleMessageIndex(scroller)).toBe(4);
        tied.remove();
        expect(findVisibleMessageIndex(scroller)).toBe(-1);
        greeting.remove();
        expect(findVisibleMessageIndex(scroller)).toBe(5);
    } finally {
        scroller.remove();
    }
    expect(findVisibleMessageIndex(scroller)).toBeNull();
});

it("accepts and clamps whole, one-based turns", () => {
    expect(["  +2 ", "-3", "99"].map((raw) => clampTurnNumber(raw, 5))).toEqual([2, 1, 5]);
    for (const raw of ["", "1.5", "1e2", "1 turn", "9007199254740992"]) {
        expect(clampTurnNumber(raw, 5)).toBeNull();
    }
    expect(clampTurnNumber("1", 0)).toBeNull();
});

it("steps between the greeting, local rows, and neighboring windows", () => {
    const middle = { startIndex: 4, loadedCount: 3, totalMessages: 9, hasGreeting: true };
    expect(computeStepTarget(1, "prev", middle)).toEqual({ kind: "local", localIndex: 0 });
    expect(computeStepTarget(1, "next", middle)).toEqual({ kind: "local", localIndex: 2 });
    expect(computeStepTarget(0, "prev", middle)).toEqual({ kind: "loadWindow", absoluteIndex: 3 });
    expect(computeStepTarget(2, "next", middle)).toEqual({ kind: "loadWindow", absoluteIndex: 7 });
    expect(computeStepTarget(-1, "next", middle)).toEqual({ kind: "loadWindow", absoluteIndex: 0 });
    expect(computeStepTarget(null, "prev", middle)).toEqual({ kind: "local", localIndex: 2 });
    expect(computeStepTarget(null, "next", middle)).toEqual({ kind: "local", localIndex: 0 });

    const whole = { ...middle, startIndex: 0, totalMessages: 3 };
    expect(computeStepTarget(0, "prev", whole)).toEqual({ kind: "greeting" });
    expect(computeStepTarget(0, "prev", { ...whole, hasGreeting: false })).toBeNull();
    expect(computeStepTarget(-1, "next", whole)).toEqual({ kind: "local", localIndex: 0 });
    expect(computeStepTarget(-1, "prev", whole)).toBeNull();
    expect(computeStepTarget(2, "next", whole)).toBeNull();
});
