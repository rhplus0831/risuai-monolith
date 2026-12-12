import { afterEach, beforeEach, expect, it } from "vitest";
import { changeLanguage, language } from "src/lang";
import type { MemoryTaskActionResult } from "src/ts/process/memoryTasks.svelte";
import { memoryTaskActionNotice, memoryTaskStatusLine } from "./taskStatusLine";

beforeEach(() => changeLanguage("ko"));
afterEach(() => changeLanguage("en"));

it.each([
    { reason: "repairGap", count: undefined },
    { reason: "repairGap", count: 3 },
    { reason: "usageLogFailed", count: undefined },
    { reason: "usageLogFailed", count: 3 },
])("localizes $reason with count $count instead of the server English error", ({ reason, count }) => {
    const line = memoryTaskStatusLine({
        taskId: "record",
        state: "done",
        done: 1,
        total: 1,
        terminalRevision: null,
        reason,
        error: "Server-built English diagnostic",
        ...(count === undefined ? {} : { count }),
    });
    expect(line).toMatch(/[가-힣]/);
    if (count !== undefined) expect(line).toContain(`${count}개`);
    expect(line).not.toContain("Server-built English diagnostic");
    expect(line).not.toContain(reason);
});

it("formats start and cancel action notices and stays quiet for normal completions and epoch refusals", () => {
    expect(memoryTaskActionNotice({ outcome: "pendingManual" }, "start")).toEqual({
        kind: "normal",
        text: language.memoryTasks.pendingManual,
    });
    const refusals: [Extract<MemoryTaskActionResult, { outcome: "refused" }>["reason"], string | null][] = [
        ["notEnabled", language.memoryTasks.notEnabled],
        ["chatGone", language.memoryTasks.chatGone],
        ["groupArchived", language.serverJob.groupArchived],
        ["chatTrashed", language.memoryTasks.chatTrashed],
        ["queueFull", language.memoryTasks.queueFull],
        ["shuttingDown", language.memoryTasks.unavailable],
        ["maintenance", language.memoryTasks.unavailable],
        ["discarded", language.memoryTasks.discarded],
        ["refused", language.serverJob.refusedDraft],
        ["generating", language.chatGenerating],
        ["epoch", null],
    ];
    for (const [reason, expected] of refusals) {
        expect(memoryTaskActionNotice({ outcome: "refused", reason }, "cancel"), reason).toEqual(
            expected === null ? null : { kind: "error", text: expected },
        );
    }
    expect(memoryTaskActionNotice({ outcome: "failed", stage: "save", error: "disk full" }, "start")).toEqual({
        kind: "error",
        text: language.serverJob.saveFailed.replace("{0}", () => "disk full"),
    });
    expect(memoryTaskActionNotice({ outcome: "failed", stage: "request", error: "502" }, "start")).toEqual({
        kind: "error",
        text: language.memoryTasks.startFailed("502"),
    });
    expect(memoryTaskActionNotice({ outcome: "failed", stage: "request", error: "502" }, "cancel")).toEqual({
        kind: "error",
        text: language.memoryTasks.cancelFailed("502"),
    });
    for (const outcome of ["running", "queued", "cancelled", "notCancelled", "busy", "superseded"] as const) {
        expect(memoryTaskActionNotice({ outcome }, "cancel"), outcome).toBeNull();
    }
});
