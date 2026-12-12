// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { changeLanguage, language } from "src/lang";
import { memoryChaptersResultView } from "./structuredMemory.svelte";

const { alertError } = vi.hoisted(() => ({ alertError: vi.fn() }));
vi.mock("../alert", async () => (await import("../tests/alertMock")).createAlertMock({ alertError }));
vi.mock("../storage/serverAuth", async () => (await import("../storage/tests/serverAuthMock")).createServerAuthMock());

afterEach(() => changeLanguage("en"));

it.each([
    { label: "batch", counts: { made: 1, failed: 0, left: 0 } },
    { label: "remake", counts: { remade: "replaced" } },
])("warns once in the selected language per $label chapter result object", async ({ counts }) => {
    await changeLanguage("ko");
    await import("../alert");
    alertError.mockClear();
    const result = {
        kind: "memoryChapters",
        ...counts,
        usageLogFailures: 2,
        warning: "Chapter saved; its usage log could not be saved.",
    };
    const warning = language.memoryTasks.countedReasons.usageLogFailed(result.usageLogFailures);
    expect(memoryChaptersResultView(result)).toEqual(result);
    await vi.dynamicImportSettled();
    expect(alertError).toHaveBeenCalledExactlyOnceWith(warning, { log: false });

    expect(memoryChaptersResultView(result)).toEqual(result);
    await vi.dynamicImportSettled();
    expect(alertError).toHaveBeenCalledTimes(1);
    memoryChaptersResultView({ ...result, warning: undefined });
    memoryChaptersResultView({ ...result, usageLogFailures: 0 });
    await vi.dynamicImportSettled();
    expect(alertError.mock.calls).toEqual([
        [warning, { log: false }],
        [warning, { log: false }],
    ]);
});
