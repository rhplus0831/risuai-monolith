// @vitest-environment happy-dom
import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const deps = vi.hoisted(() => ({ copyText: vi.fn<(text: string) => Promise<boolean>>() }));
vi.mock("./requestLogView", async (importOriginal) => ({
    ...(await importOriginal<typeof import("./requestLogView")>()),
    copyText: deps.copyText,
}));

import { language } from "src/lang";
import LogField from "./LogField.svelte";

let target: HTMLElement;
const mounted: object[] = [];
beforeEach(() => {
    vi.useFakeTimers();
    deps.copyText.mockReset();
    target = document.createElement("div");
    document.body.appendChild(target);
});
afterEach(async () => {
    await Promise.all(mounted.splice(0).map((instance) => unmount(instance)));
    target.remove();
    vi.clearAllTimers();
    vi.useRealTimers();
});

async function advance(ms = 0) {
    await vi.advanceTimersByTimeAsync(ms);
    flushSync();
}

function open() {
    mounted.push(mount(LogField, { target, props: { label: "Response", text: "response text", highlight: false } }));
    flushSync();
    return target.querySelector("button")!;
}

it("highlights a single JSON page and preserves its text", () => {
    const text = '{"state":"ready"}';
    mounted.push(mount(LogField, { target, props: { label: "Body", text } }));
    flushSync();
    expect(target.querySelector("pre")?.textContent).toBe(text);
    expect(target.querySelector(".hljs-string")?.textContent).toBe('"ready"');
});

describe("LogField copy feedback", () => {
    it.each([true, false])(
        "pages large fields as plain text and copies the full field (highlight %s)",
        async (highlight) => {
            const prefix = "a".repeat(16 * 1024 - 1);
            const text = prefix + "🙂<last>&";
            mounted.push(mount(LogField, { target, props: { label: "Body", text, highlight } }));
            flushSync();
            const visible = () => target.querySelector("pre")!.textContent!;
            const first = visible();
            expect(first.length).toBeLessThanOrEqual(16 * 1024);
            expect(first).toBe(prefix);
            const button = (name: string) =>
                [...target.querySelectorAll("button")].find((item) => item.textContent?.trim() === name)!;
            expect(button(language.requestLogPrevious).disabled).toBe(true);
            button(language.requestLogNext).click();
            flushSync();
            expect(visible()).toBe("🙂<last>&");
            expect(button(language.requestLogNext).disabled).toBe(true);
            deps.copyText.mockResolvedValueOnce(true);
            target.querySelector(".lucide-copy")!.closest("button")!.click();
            await advance();
            expect(deps.copyText).toHaveBeenCalledExactlyOnceWith(text);
            button(language.requestLogPrevious).click();
            flushSync();
            expect(visible()).toBe(first);
        },
    );

    it("shows localized failure text and title without a copied check when copying resolves false, then clears after 1.5 seconds", async () => {
        deps.copyText.mockResolvedValueOnce(false);
        const button = open();
        button.click();
        await advance();

        expect(deps.copyText).toHaveBeenCalledWith("response text");
        expect(target.textContent).toContain(language.requestLogCopyFailed);
        expect(target.querySelector('[role="status"]')?.textContent).toBe(language.requestLogCopyFailed);
        expect(button.title).toBe(language.requestLogCopyFailed);
        expect(button.querySelector(".lucide-check")).toBeNull();

        await advance(1499);
        expect(target.textContent).toContain(language.requestLogCopyFailed);
        expect(button.title).toBe(language.requestLogCopyFailed);
        await advance(1);
        expect(target.textContent).not.toContain(language.requestLogCopyFailed);
        expect(button.title).toBe(language.copy);
        expect(button.querySelector(".lucide-copy")).not.toBeNull();
    });

    it("shows the copied check without failure text when copying resolves true, then clears after 1.5 seconds", async () => {
        deps.copyText.mockResolvedValueOnce(true);
        const button = open();
        button.click();
        await advance();

        expect(deps.copyText).toHaveBeenCalledWith("response text");
        expect(button.querySelector(".lucide-check")).not.toBeNull();
        expect(target.textContent).not.toContain(language.requestLogCopyFailed);
        expect(button.title).toBe(language.copy);

        await advance(1499);
        expect(button.querySelector(".lucide-check")).not.toBeNull();
        await advance(1);
        expect(button.querySelector(".lucide-check")).toBeNull();
        expect(button.querySelector(".lucide-copy")).not.toBeNull();
        expect(target.textContent).not.toContain(language.requestLogCopyFailed);
    });
});
