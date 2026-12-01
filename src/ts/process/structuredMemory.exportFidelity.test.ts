// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import { memoryChaptersResultView } from "./structuredMemory.svelte";

const { alertError } = vi.hoisted(() => ({ alertError: vi.fn() }));
vi.mock("../alert", async () => (await import("../tests/alertMock")).createAlertMock({ alertError }));
vi.mock("../storage/serverAuth", async () => (await import("../storage/tests/serverAuthMock")).createServerAuthMock());

it.each([
    { label: "batch", counts: { made: 1, failed: 0, left: 0 } },
    { label: "remake", counts: { remade: "replaced" } },
])("warns once per $label chapter result object", async ({ counts }) => {
    await import("../alert");
    alertError.mockClear();
    const result = {
        kind: "memoryChapters",
        ...counts,
        usageLogFailures: 1,
        warning: "Chapter saved; its usage log could not be saved.",
    };
    expect(memoryChaptersResultView(result)).toEqual(result);
    await vi.dynamicImportSettled();
    expect(alertError).toHaveBeenCalledExactlyOnceWith(result.warning, { log: false });

    expect(memoryChaptersResultView(result)).toEqual(result);
    await vi.dynamicImportSettled();
    expect(alertError).toHaveBeenCalledTimes(1);
    memoryChaptersResultView({ ...result });
    memoryChaptersResultView({ ...result, usageLogFailures: 0 });
    await vi.dynamicImportSettled();
    expect(alertError.mock.calls).toEqual([
        [result.warning, { log: false }],
        [result.warning, { log: false }],
    ]);
});
