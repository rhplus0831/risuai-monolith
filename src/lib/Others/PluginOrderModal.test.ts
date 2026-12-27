// @vitest-environment happy-dom

import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RisuPlugin } from "src/ts/plugins/plugins.svelte";

const sortableState = vi.hoisted(() => ({
    options: null as null | {
        onStart?: (evt: { item: HTMLElement; from: HTMLElement }) => void;
        onEnd?: (evt: { item: HTMLElement; from: HTMLElement; oldIndex?: number; newIndex?: number }) => void;
        filter?: string;
        preventOnFilter?: boolean;
        forceFallback?: boolean;
        fallbackOnBody?: boolean;
    },
    destroy: vi.fn(),
}));

vi.mock("sortablejs/modular/sortable.core.esm.js", () => ({
    default: {
        create: (_element: HTMLElement, options: typeof sortableState.options) => {
            sortableState.options = options;
            return { destroy: sortableState.destroy };
        },
    },
}));

import { language } from "src/lang";
import { settings } from "src/ts/storage/settingsViews.svelte";
import { installFlatDatabase } from "src/ts/storage/tests/installFlatDatabase";
import PluginOrderModal from "./PluginOrderModal.svelte";

function makePlugin(
    name: string,
    version: string | number = "3.0",
    enabled = true,
    extra: Partial<RisuPlugin> = {},
): RisuPlugin {
    return {
        name,
        script: `// ${name}`,
        version: version as RisuPlugin["version"],
        enabled,
        arguments: {},
        realArg: {},
        customLink: [],
        argMeta: {},
        ...extra,
    };
}

let target: HTMLDivElement;
let instance: ReturnType<typeof mount> | undefined;

beforeEach(() => {
    vi.clearAllMocks();
    sortableState.options = null;
    target = document.createElement("div");
    document.body.append(target);
});

afterEach(() => {
    if (instance) {
        unmount(instance);
        instance = undefined;
    }
    target.remove();
});

function mountModal(plugins: RisuPlugin[], onclose = vi.fn(), onapply = vi.fn()) {
    installFlatDatabase({ characters: [], plugins });
    instance = mount(PluginOrderModal, { target, props: { onclose, onapply } });
    flushSync();
    return { onclose, onapply };
}

const rowLabels = () =>
    [...target.querySelectorAll(".plugin-order-list > div")].map(
        (row) => row.querySelector("span.flex-1")?.textContent,
    );

const buttonByText = (text: string) =>
    [...target.querySelectorAll("button")].find((button) => button.textContent?.trim() === text)!;

describe("PluginOrderModal", () => {
    it("renders only API 3.0 plugins without V2/2.1 pinned copy and uses position-based arrow classes", () => {
        mountModal([
            makePlugin("legacy-a", "2.1"),
            makePlugin("alpha", "3.0", true, { displayName: "Alpha" }),
            makePlugin("beta", "3.0", false, { displayName: "Beta" }),
        ]);

        expect(rowLabels()).toEqual(["Alpha", "Beta"]);
        expect(target.textContent).not.toContain("2.1");
        expect(target.textContent).toContain(language.pluginLoadOrderDesc);
        expect(target.textContent).toContain(language.disabled);

        const rows = [...target.querySelectorAll(".plugin-order-list > div")];
        expect(rows[0].querySelector(".plugin-order-up")?.className).not.toContain("disabled:opacity-30");
        expect(rows[1].querySelector(".plugin-order-down")?.className).not.toContain("disabled:opacity-30");
        expect((rows[0].querySelector(".plugin-order-up") as HTMLButtonElement).disabled).toBe(true);
        expect((rows[1].querySelector(".plugin-order-down") as HTMLButtonElement).disabled).toBe(true);
        expect(buttonByText(language.apply).disabled).toBe(true);
    });

    it("reorders with arrows, leaves settings untouched on Cancel, and reconciles concurrent edits on Apply", () => {
        const legacy = makePlugin("legacy-a", "2.1");
        const p1 = makePlugin("alpha", "3.0");
        const p2 = makePlugin("beta", "3.0");
        const p3 = makePlugin("gamma", "3.0");
        const { onclose, onapply } = mountModal([legacy, p1, p2, p3]);

        const rows = [...target.querySelectorAll(".plugin-order-list > div")];
        (rows[0].querySelector(".plugin-order-down") as HTMLButtonElement).click();
        flushSync();
        expect(rowLabels()).toEqual(["beta", "alpha", "gamma"]);
        expect(buttonByText(language.apply).disabled).toBe(false);

        buttonByText(language.cancel).click();
        flushSync();
        expect(onclose).toHaveBeenCalledTimes(1);
        expect(onapply).not.toHaveBeenCalled();
        expect(settings.plugins.map((p) => p.name)).toEqual(["legacy-a", "alpha", "beta", "gamma"]);

        unmount(instance!);
        instance = undefined;

        const applied = mountModal([legacy, p1, p2, p3]);
        const freshRows = [...target.querySelectorAll(".plugin-order-list > div")];
        (freshRows[2].querySelector(".plugin-order-up") as HTMLButtonElement).click();
        flushSync();
        expect(rowLabels()).toEqual(["alpha", "gamma", "beta"]);

        // Simulate concurrent remote edit to beta, removal of alpha, addition of delta, and untouched legacy row.
        const betaUpdated = makePlugin("beta", "3.0", false, { script: "// updated beta" });
        const deltaAdded = makePlugin("delta", "3.0");
        settings.plugins = [legacy, p1, betaUpdated, p3, deltaAdded];

        buttonByText(language.apply).click();
        flushSync();
        expect(settings.plugins.map((p) => p.name)).toEqual(["alpha", "gamma", "beta", "delta", "legacy-a"]);
        expect(settings.plugins.find((p) => p.name === "beta")?.script).toBe("// updated beta");
        expect(applied.onapply).toHaveBeenCalledTimes(1);
        expect(applied.onclose).toHaveBeenCalledTimes(1);
    });

    it("preserves duplicate plugin names and skips reload if concurrent removal leaves the same order", () => {
        const dupA = makePlugin("same", "3.0", true, { script: "// a" });
        const dupB = makePlugin("same", "3.0", true, { script: "// b" });
        const other = makePlugin("other", "3.0");
        const { onapply } = mountModal([dupA, other, dupB]);

        const rows = [...target.querySelectorAll(".plugin-order-list > div")];
        (rows[1].querySelector(".plugin-order-up") as HTMLButtonElement).click();
        flushSync();
        buttonByText(language.apply).click();
        flushSync();

        expect(settings.plugins.map((p) => p.script)).toEqual(["// other", "// a", "// b"]);
        expect(onapply).toHaveBeenCalledTimes(1);

        unmount(instance!);
        instance = undefined;

        const second = mountModal([makePlugin("a", "3.0"), makePlugin("b", "3.0")]);
        const secondRows = [...target.querySelectorAll(".plugin-order-list > div")];
        (secondRows[0].querySelector(".plugin-order-down") as HTMLButtonElement).click();
        flushSync();
        settings.plugins = [makePlugin("a", "3.0")];
        buttonByText(language.apply).click();
        flushSync();

        expect(second.onapply).not.toHaveBeenCalled();
    });

    it("restores a dragged last row before Svelte's list anchor node and clears inline drag styles", () => {
        mountModal([makePlugin("alpha", "3.0"), makePlugin("beta", "3.0"), makePlugin("gamma", "3.0")]);
        const list = target.querySelector<HTMLDivElement>(".plugin-order-list")!;
        const initialChildren = [...list.children] as HTMLElement[];
        const lastRow = initialChildren[2];
        const anchorNode = lastRow.nextSibling;

        // Simulate SortableJS moving the last row to index 0 and setting transform/transition styles.
        sortableState.options?.onStart?.({ item: lastRow, from: list });
        list.insertBefore(lastRow, initialChildren[0]);
        lastRow.style.transform = "translate3d(0, -40px, 0)";
        lastRow.style.transition = "transform 150ms";

        sortableState.options?.onEnd?.({ item: lastRow, from: list, oldIndex: 2, newIndex: 0 });
        flushSync();

        expect(lastRow.style.transform).toBe("");
        expect(lastRow.style.transition).toBe("");
        expect(rowLabels()).toEqual(["gamma", "alpha", "beta"]);
        // Svelte's list anchor stays immediately after the final row.
        if (anchorNode) {
            expect(list.lastElementChild?.nextSibling).toBe(anchorNode);
        }
    });
});
