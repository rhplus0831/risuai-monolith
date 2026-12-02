import { afterEach, beforeEach, expect, it } from "vitest";
import { changeLanguage } from "src/lang";
import { memoryTaskStatusLine } from "./taskStatusLine";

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
