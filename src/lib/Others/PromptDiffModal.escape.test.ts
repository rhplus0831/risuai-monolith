// @vitest-environment happy-dom

import { flushSync, mount, unmount } from "svelte";
import { writable, type Writable } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

// The prompt comparison is the topmost layer over the preset list, so Escape closes it through its
// own close (which saves the preferences) and never reaches the global hotkey listener
// (`hotkey.ts`), which would close the preset list under it too. The modal listens on the document
// in the capture phase; an alert or the terminal notice above it keeps its Escape, and other keys
// pass through.

vi.mock("src/ts/alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({
        terminalNotice: (await import("svelte/store")).writable<string | null>(null),
    }),
);
vi.mock("src/ts/process/modules", async () => (await import("src/ts/tests/moduleParserMocks")).createModulesMock());
vi.mock("src/ts/parser/parser.svelte", async () => (await import("src/ts/tests/moduleParserMocks")).createParserMock());
vi.mock("src/ts/globalApi.svelte", async () => (await import("src/ts/tests/globalApiMock")).createGlobalApiMock());

import { alertError, doingAlert, terminalNotice } from "src/ts/alert";
import { settings } from "src/ts/storage/settingsViews.svelte";
import { installFlatDatabase } from "src/ts/storage/tests/installFlatDatabase";
import PromptDiffModal from "./PromptDiffModal.svelte";

const mounted: ReturnType<typeof mount>[] = [];
/** What a bubbling document listener (the global hotkey handler's phase) sees. */
const bubbled = vi.fn();
const key = (name: string) => new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true });

function render() {
    const onClose = vi.fn();
    const target = document.createElement("div");
    document.body.appendChild(target);
    mounted.push(mount(PromptDiffModal, { target, props: { firstPresetId: "p1", secondPresetId: "p2", onClose } }));
    flushSync();
    return { target, onClose };
}

beforeEach(() => {
    installFlatDatabase({
        characters: [],
        botPresets: [
            { id: "p1", name: "One", promptTemplate: [{ type: "plain", type2: "normal", text: "a", role: "system" }] },
            { id: "p2", name: "Two", promptTemplate: [{ type: "plain", type2: "normal", text: "b", role: "system" }] },
        ],
    } as any);
    settings.ui.promptDiffPrefs = undefined as any;
    document.addEventListener("keydown", bubbled);
    vi.mocked(doingAlert).mockReturnValue(false);
    (terminalNotice as unknown as Writable<string | null>).set(null);
});

afterEach(async () => {
    document.removeEventListener("keydown", bubbled);
    bubbled.mockClear();
    await Promise.all(mounted.splice(0).map((instance) => unmount(instance)));
    document.body.replaceChildren();
});

describe("the comparison's Escape", () => {
    it("closes the comparison through its own close, saves the preferences, and never reaches the bubbling listener", () => {
        const modal = render();
        const inside = modal.target.querySelector("button")!;
        const event = key("Escape");
        inside.dispatchEvent(event);
        expect(modal.onClose).toHaveBeenCalledTimes(1);
        expect(event.defaultPrevented).toBe(true);
        expect(bubbled).not.toHaveBeenCalled();
        expect(settings.ui.promptDiffPrefs).toMatchObject({ diffStyle: expect.any(String) });
    });

    it("leaves Escape to an alert or the terminal notice above it, and lets other keys through", () => {
        const modal = render();
        vi.mocked(doingAlert).mockReturnValue(true);
        document.body.dispatchEvent(key("Escape"));
        expect(modal.onClose).not.toHaveBeenCalled();
        expect(bubbled).toHaveBeenCalledTimes(1);

        vi.mocked(doingAlert).mockReturnValue(false);
        (terminalNotice as unknown as Writable<string | null>).set("restored");
        document.body.dispatchEvent(key("Escape"));
        expect(modal.onClose).not.toHaveBeenCalled();
        expect(bubbled).toHaveBeenCalledTimes(2);

        (terminalNotice as unknown as Writable<string | null>).set(null);
        document.body.dispatchEvent(key("a"));
        expect(modal.onClose).not.toHaveBeenCalled();
        expect(bubbled).toHaveBeenCalledTimes(3);
    });

    it("stops listening once it is closed", async () => {
        const modal = render();
        await unmount(mounted.pop()!);
        document.body.dispatchEvent(key("Escape"));
        expect(modal.onClose).not.toHaveBeenCalled();
        expect(bubbled).toHaveBeenCalledTimes(1);
    });
});

it("keeps the Diff, Format and View radios focusable while they are visually hidden", () => {
    const { target } = render();
    const radios = [...target.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
    expect(new Set(radios.map((radio) => radio.name))).toEqual(new Set(["diffStyle", "formatStyle", "viewStyle"]));
    for (const radio of radios) {
        expect([...radio.classList]).toContain("sr-only");
        // `display: none` takes an input out of the tab order.
        expect([...radio.classList]).not.toContain("hidden");
    }
});

describe("a failed load of the diff module", () => {
    type DiffModule = typeof import("diff");
    /** Replaces `diff` for the next import, and resolves with the real module once the replacement is in effect. */
    function replaceDiff(load: () => Promise<DiffModule>) {
        vi.doMock("diff", load);
        // Vitest applies a queued mock while it fetches another module.
        return vi.importActual<DiffModule>("diff");
    }
    /** Holds the next import of `diff` until the test fails it. */
    async function holdDiff() {
        let start!: () => void;
        let fail!: (error: Error) => void;
        const started = new Promise<void>((resolve) => (start = resolve));
        const load = new Promise<DiffModule>((_, reject) => (fail = reject));
        onTestFinished(() => void vi.doUnmock("diff"));
        const real = await replaceDiff(() => {
            start();
            return load;
        });
        return { started, fail, real };
    }
    async function settle() {
        await vi.dynamicImportSettled();
        await new Promise((resolve) => setImmediate(resolve));
        flushSync();
    }

    beforeEach(() => void vi.mocked(alertError).mockReset());

    it("is shown, and the next recompute imports the module again", async () => {
        const diff = await holdDiff();
        const { target } = render();
        await diff.started;
        const error = new Error("The chunk is missing");
        diff.fail(error);
        await settle();
        // Vitest wraps the error of a mock factory.
        expect(alertError).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ cause: error }));
        expect(target.textContent).not.toContain("Role: system");

        await replaceDiff(async () => diff.real);
        const legacy = [...target.querySelectorAll("label")].find((label) => label.textContent?.trim() === "Legacy")!;
        legacy.querySelector("input")!.click();
        flushSync();
        await settle();
        expect(target.textContent).toContain("Role: system");
        expect(alertError).toHaveBeenCalledOnce();
    });

    it("is not reported once the comparison is closed", async () => {
        const diff = await holdDiff();
        render();
        await diff.started;
        await unmount(mounted.pop()!);
        diff.fail(new Error("The chunk is missing"));
        await settle();
        expect(alertError).not.toHaveBeenCalled();
    });
});
