import type { Component } from "svelte";
import { expect, it, vi } from "vitest";
import { lazyComponent } from "./lazyComponent.svelte";

const component: Component = () => ({});

it("starts only on read, shares a pending import and caches the resolved component", async () => {
    const load = vi.fn(async () => ({ default: component }));
    const lazy = lazyComponent(load);
    expect(load).not.toHaveBeenCalled();

    expect(lazy.component).toBeUndefined();
    expect(lazy.component).toBeUndefined();
    expect(load).toHaveBeenCalledTimes(1);
    await load.mock.results[0].value;

    expect(lazy.component).toBe(component);
    expect(lazy.component).toBe(component);
    expect(load).toHaveBeenCalledTimes(1);
});

it("retries the import after a rejected load", async () => {
    const error = new Error("Chunk unavailable");
    const report = vi.spyOn(console, "error").mockImplementation(() => {});
    const load = vi.fn(async () => ({ default: component })).mockRejectedValueOnce(error);
    const lazy = lazyComponent(load);
    try {
        expect(lazy.component).toBeUndefined();
        await expect(load.mock.results[0].value).rejects.toBe(error);
        expect(report).toHaveBeenCalledExactlyOnceWith(error);

        expect(lazy.component).toBeUndefined();
        expect(load).toHaveBeenCalledTimes(2);
        await load.mock.results[1].value;
        expect(lazy.component).toBe(component);
    } finally {
        report.mockRestore();
    }
});
