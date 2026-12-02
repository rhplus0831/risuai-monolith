// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { applyLogLevel, parseLogLevel } from "../logLevel.ts";

// `RISU_LOG_LEVEL`: unset is `info`; each level keeps its own console methods and those before it and
// silences the rest; an unknown value stops the start with the variable's name.

function fakeConsole() {
    return { error: vi.fn(), warn: vi.fn(), log: vi.fn(), info: vi.fn(), debug: vi.fn() };
}

function printed(level: Parameters<typeof applyLogLevel>[0]) {
    const target = fakeConsole();
    const originals = { ...target };
    applyLogLevel(level, target);
    for (const method of ["error", "warn", "log", "info", "debug"] as const) {
        target[method](method);
    }
    return (["error", "warn", "log", "info", "debug"] as const).filter((m) => originals[m].mock.calls.length > 0);
}

describe("parseLogLevel", () => {
    it("reads unset or blank as info and accepts the four names in any case", () => {
        expect(parseLogLevel(undefined)).toBe("info");
        expect(parseLogLevel("  ")).toBe("info");
        expect(parseLogLevel("DEBUG")).toBe("debug");
        expect(parseLogLevel(" warn ")).toBe("warn");
        expect(parseLogLevel("error")).toBe("error");
    });

    it("throws with the variable's name on any other value", () => {
        expect(() => parseLogLevel("verbose")).toThrow(/RISU_LOG_LEVEL/);
    });
});

describe("applyLogLevel", () => {
    it("keeps each level's methods and those of the levels before it", () => {
        expect(printed("error")).toEqual(["error"]);
        expect(printed("warn")).toEqual(["error", "warn"]);
        expect(printed("info")).toEqual(["error", "warn", "log", "info"]);
        expect(printed("debug")).toEqual(["error", "warn", "log", "info", "debug"]);
    });
});
