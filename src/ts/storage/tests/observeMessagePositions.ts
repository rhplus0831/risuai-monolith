import { onTestFinished, vi } from "vitest";

/** Observe the cache loaded by this test's module graph, including after a fresh boot. */
export async function observeMessagePositions() {
    const { MessagePositions } = await import("../messagePositions");
    const builds = vi.spyOn(MessagePositions.prototype, "build");
    const lookups = vi.spyOn(MessagePositions.prototype, "positionOf");
    onTestFinished(() => {
        builds.mockRestore();
        lookups.mockRestore();
    });
    return (since = { builds: 0, lookups: 0 }) => ({
        builds: builds.mock.calls.length - since.builds,
        lookups: lookups.mock.calls.length - since.lookups,
    });
}
