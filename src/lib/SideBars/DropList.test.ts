// @vitest-environment happy-dom

import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeEach, expect, it } from "vitest";
import { language } from "src/lang";
import { activePreset } from "src/ts/storage/settingsViews.svelte";
import { installFlatDatabase } from "src/ts/storage/tests/installFlatDatabase";
import DropList from "./DropList.svelte";

// The prompt order list of the preset settings, bound to a preset's `formatingOrder`.
type Order = typeof activePreset.formatingOrder;

let target: HTMLDivElement;
let instance: ReturnType<typeof mount> | undefined;

beforeEach(() => {
    target = document.createElement("div");
    document.body.append(target);
});
afterEach(async () => {
    if (instance) await unmount(instance);
    instance = undefined;
    target.remove();
});

function render(order: string[]) {
    installFlatDatabase({ formatingOrder: [...order] });
    instance = mount(DropList, {
        target,
        props: {
            get list() {
                return activePreset.formatingOrder;
            },
            set list(next: Order) {
                activePreset.formatingOrder = next;
            },
        },
    });
    flushSync();
}
const labels = () => [...target.querySelectorAll("span")].map((label) => label.textContent);
function click(direction: "Up" | "Down", index: number) {
    const row = target.querySelectorAll("span")[index].parentElement!;
    row.querySelectorAll("button")[direction === "Up" ? 0 : 1].click();
    flushSync();
}
function expectOrder(order: (keyof typeof language.formating)[]) {
    expect([...activePreset.formatingOrder]).toEqual(order);
    expect(labels()).toEqual(order.map((item) => language.formating[item]));
}

it.each(["Up", "Down"] as const)("%s leaves a single item as it is, having no neighbor to swap with", (direction) => {
    render(["main"]);
    expectOrder(["main"]);
    click(direction, 0);
    expectOrder(["main"]);
});

it.each([
    ["Up on a middle item swaps with the one above", "Up", 1, ["chats", "main", "lorebook"]],
    ["Down on a middle item swaps with the one below", "Down", 1, ["main", "lorebook", "chats"]],
    ["Up on the first item swaps with the second", "Up", 0, ["chats", "main", "lorebook"]],
    ["Down on the last item swaps with the one before it", "Down", 2, ["main", "lorebook", "chats"]],
] as const)("%s", (_title, direction, index, expected) => {
    render(["main", "chats", "lorebook"]);
    click(direction, index);
    expectOrder([...expected]);
});
