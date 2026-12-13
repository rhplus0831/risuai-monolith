// @vitest-environment node
import { describe, expect, it } from "vitest";
import { parseCLI } from "vitest/node";
import { mergeRerun, planRerun, slowerLine, summaryLine, withoutFilters } from "./agentTestResults.mjs";

function file(
    name: string,
    counts: { passed?: number; failed?: number; errors?: number; skipped?: number; pending?: number } = {},
    failures: string[] = [],
) {
    return {
        file: name,
        passed: counts.passed ?? 0,
        failed: counts.failed ?? 0,
        skipped: counts.skipped ?? 0,
        pending: counts.pending ?? 0,
        errors: counts.errors ?? 0,
        failures: failures.map((test, i) => ({ id: String(i), name: `${name} > ${test}`, message: `${test} broke` })),
    };
}

function report(
    files: (ReturnType<typeof file> & { passedTasks?: Record<string, string> })[],
    extra: { reason?: string; unhandledErrors?: number } = {},
) {
    return { reason: "failed", durationMs: 12_300, unhandledErrors: 0, slowLines: [], files, ...extra };
}

describe("planRerun", () => {
    it("reruns only the files that failed", () => {
        const plan = planRerun(
            report([
                file("a.test.ts", { passed: 3 }),
                file("b.test.ts", { failed: 1 }),
                file("c.test.ts", { errors: 1 }),
            ]),
        );
        expect(plan).toEqual({ files: ["b.test.ts", "c.test.ts"] });
    });

    it("does not rerun more failed files than the cap, and says why", () => {
        const files = ["a", "b", "c"].map((name) => file(`${name}.test.ts`, { failed: 1 }));
        expect(planRerun(report(files), 2)).toEqual({ files: [], reason: expect.stringContaining("3 files failed") });
        expect(planRerun(report(files), 3).files).toHaveLength(3);
    });

    it("does not rerun a run with unhandled errors, an interrupted run, or a run without results", () => {
        const failing = [file("a.test.ts", { failed: 1 })];
        expect(planRerun(report(failing, { unhandledErrors: 1 })).files).toEqual([]);
        expect(planRerun(report(failing, { reason: "interrupted" })).files).toEqual([]);
        expect(planRerun(null).files).toEqual([]);
    });
});

describe("withoutFilters", () => {
    it.each([
        ["-t", "src", "--tags-filter=!slow", "src"],
        ["src", "-t", "src", "--tags-filter=!slow"],
        ["--shard=1/2", "path", "server", "-t", "src", "--tags-filter=!slow"],
        ["--shard", "1/2", "src", "-t", "src", "src", "--tags-filter=!slow"],
        ["--changed", "-t", "src", "--tags-filter=!slow"],
        ["--changed=HEAD~1", "-t", "src", "--tags-filter=!slow"],
        ["--changed", "HEAD~1", "-t", "src", "--tags-filter=!slow"],
    ])("preserves the test name and tags for a single file retry of %j", (...args) => {
        const { options } = withoutFilters(args, parseCLI);
        const retry = parseCLI(["vitest", "run", ...options, "src/suite.test.ts"]);
        expect(retry.filter).toEqual(["src/suite.test.ts"]);
        expect(retry.options.testNamePattern).toBe("src");
        expect(retry.options.tagsFilter).toEqual(["!slow"]);
        expect(retry.options.shard).toBeUndefined();
        expect(retry.options.changed).toBeUndefined();
    });
});

describe("mergeRerun", () => {
    const fullRun = () =>
        report([
            file("a.test.ts", { passed: 4 }),
            file("b.test.ts", { passed: 1, failed: 1 }, ["times out under load"]),
            file("c.test.ts", { passed: 2, failed: 1 }, ["real bug"]),
        ]);
    const clean = (name: string, passed: number, recovered: string) => ({
        file: name,
        code: 0,
        stdout: `OK ${passed} passed (1 files, 0.5s)\n`,
        report: report([{ ...file(name, { passed }), passedTasks: { 0: `${name} > ${recovered}` } }], {
            reason: "passed",
        }),
    });

    it("counts a file that passes alone as passed and lists its full-run failures as FLAKY", () => {
        const run = report([file("a.test.ts", { passed: 4 }), file("b.test.ts", { passed: 1, failed: 1 }, ["slow"])]);
        const merged = mergeRerun(run, [clean("b.test.ts", 2, "slow")], 500);

        expect(merged.code).toBe(0);
        expect(merged.flaky).toEqual([{ name: "b.test.ts > slow", message: "slow broke" }]);
        expect(merged.stdout).toContain(
            "FLAKY 1 test failed in the full run and passed when their files ran again alone",
        );
        expect(merged.stdout.trimEnd().split("\n").at(-1)).toBe(
            "OK 6 passed (2 files, 12.3s, 1 failed file rerun alone in 0.5s)",
        );
    });

    it("keeps a file that fails again alone failing and shows that run's failures, not the full run's", () => {
        const failedAgain = {
            file: "c.test.ts",
            code: 1,
            stdout: "FAIL c.test.ts > real bug\n  expected 1 to be 2\n\nFAIL 1 failed, 2 passed (1 of 1 files failed, 0.4s)\n",
            report: report([file("c.test.ts", { passed: 2, failed: 1 }, ["real bug"])]),
        };
        const merged = mergeRerun(fullRun(), [clean("b.test.ts", 2, "times out under load"), failedAgain], 900);

        expect(merged.code).toBe(1);
        expect(merged.flaky.map(({ name }) => name)).toEqual(["b.test.ts > times out under load"]);
        expect(merged.stdout).toContain("RERUN c.test.ts failed again when run alone");
        expect(merged.stdout).toContain("FAIL c.test.ts > real bug\n  expected 1 to be 2");
        expect(merged.stdout).not.toContain("FAIL 1 failed, 2 passed (1 of 1 files failed");
        expect(merged.stdout.trimEnd().split("\n").at(-1)).toBe(
            "FAIL 1 failed, 8 passed (1 of 3 files failed, 12.3s, 2 failed files rerun alone in 0.9s)",
        );
    });

    it.each([
        ["missing report", null, 1],
        ["missing file", report([], { reason: "passed" }), 0],
        ["other file", report([file("other", { passed: 1 })], { reason: "passed" }), 0],
        ["all skipped", report([file("b", { skipped: 1 })], { reason: "passed" }), 0],
        ["interrupted", report([file("b", { pending: 1 })], { reason: "interrupted" }), 1],
        ["failed teardown", clean("b", 1, "slow").report, 1],
        ["report disagrees with exit", { ...clean("b", 1, "slow").report, reason: "failed" }, 0],
        ["unhandled error", { ...clean("b", 1, "slow").report, unhandledErrors: 1 }, 1],
        [
            "unfinished test",
            report([{ ...file("b", { passed: 1, pending: 1 }), passedTasks: { 0: "b > slow" } }], { reason: "passed" }),
            0,
        ],
        [
            "different task with same name",
            report([{ ...file("b", { passed: 1 }), passedTasks: { 1: "b > slow" } }], { reason: "passed" }),
            0,
        ],
        ["different name at same position", clean("b", 1, "different").report, 0],
        ["changed number of rows", clean("b", 2, "slow").report, 0],
    ] as const)("preserves the original failure when a retry is inconclusive (%s)", (_, retry, code) => {
        const run = report([file("b", { failed: 1 }, ["slow"])]);
        const merged = mergeRerun(run, [{ file: "b", code, stdout: "", report: retry }], 100);
        expect(merged.code).toBe(1);
        expect(merged.flaky).toEqual([]);
        expect(merged.stdout).toContain("b > slow");
        expect(merged.stdout).toContain("slow broke");
        expect(merged.stdout.trimEnd().split("\n").at(-1)).toMatch(/^FAIL 1 failed/);
    });
});

describe("summaryLine", () => {
    it("is FAIL when the run did not pass even without failed tests", () => {
        expect(
            summaryLine({
                reason: "failed",
                files: [file("a.test.ts", { passed: 1 })],
                unhandledErrors: 1,
                durationMs: 1000,
            }),
        ).toBe("FAIL 0 failed, 1 passed, 1 unhandled errors (0 of 1 files failed, 1.0s)");
    });
});

describe("slowerLine", () => {
    const previous = { exitCode: 0, durationMs: 85_000 };

    it("warns when a passing run took much longer than the previous passing run", () => {
        const line = slowerLine(previous, 0, 303_000);
        expect(line).toMatch(/^SLOWER this run took 303s; the previous passing run with these arguments took 85s /);
        expect(line).not.toContain("\n");
    });

    it("says nothing for a run within one and a half times the previous one", () => {
        expect(slowerLine(previous, 0, 127_000)).toBe("");
        expect(slowerLine(previous, 0, 128_000)).not.toBe("");
    });

    it("says nothing when a short run is slower by less than thirty seconds", () => {
        expect(slowerLine({ exitCode: 0, durationMs: 2_000 }, 0, 31_000)).toBe("");
        expect(slowerLine({ exitCode: 0, durationMs: 2_000 }, 0, 32_000)).not.toBe("");
    });

    it("compares passing runs only, and needs a previous duration", () => {
        expect(slowerLine(previous, 1, 303_000)).toBe("");
        expect(slowerLine({ exitCode: 1, durationMs: 85_000 }, 0, 303_000)).toBe("");
        expect(slowerLine({ exitCode: 0 }, 0, 303_000)).toBe("");
        expect(slowerLine(null, 0, 303_000)).toBe("");
    });
});
