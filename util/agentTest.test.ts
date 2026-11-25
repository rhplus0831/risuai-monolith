// @vitest-environment node
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";

const fixture = "src/input.local";

function project() {
    const root = mkdtempSync(path.join(tmpdir(), "agent-test-cache-"));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const env = {
        ...process.env,
        GIT_CONFIG_GLOBAL: devNull,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_AUTHOR_NAME: "test",
        GIT_AUTHOR_EMAIL: "test@example.invalid",
        GIT_COMMITTER_NAME: "test",
        GIT_COMMITTER_EMAIL: "test@example.invalid",
    };
    const git = (...args: string[]) => execFileSync("git", args, { cwd: root, env, stdio: "pipe" });
    git("init", "--quiet", "--initial-branch=dev");

    const write = (file: string, text: string) => {
        const target = path.join(root, file);
        mkdirSync(path.dirname(target), { recursive: true });
        writeFileSync(target, text);
    };
    mkdirSync(path.join(root, "util/playwright"), { recursive: true });
    for (const file of [
        "agentTest.mjs",
        "agentTestResults.mjs",
        "agentTestScope.mjs",
        "agentE2e.mjs",
        "playwright/globalSetup.mjs",
        "playwright/stack.mjs",
        "typeCheckCache.mjs",
        "workingTree.mjs",
    ]) {
        copyFileSync(path.join(import.meta.dirname, file), path.join(root, "util", file));
    }
    write(".gitignore", "*.local\nnode_modules/\ndist/\nsave/\n");
    write(fixture, "pass");
    write(
        "node_modules/vitest/package.json",
        JSON.stringify({ version: "1.0.0", exports: { "./node": "./node.mjs" } }),
    );
    // What the wrapper asks before taking the whole-suite lock: every run here names a file, so none takes it.
    write("node_modules/vitest/node.mjs", `export const parseCLI = () => ({ filter: ["input.test.ts"] });`);
    write(
        "node_modules/vitest/vitest.mjs",
        `import { readFileSync, writeFileSync } from "node:fs";
        const value = readFileSync(${JSON.stringify(fixture)}, "utf8");
        if (process.env.AGENT_TEST_FIXTURE_MUTATE === "1") {
            writeFileSync(${JSON.stringify(fixture)}, "fail");
        }
        // A file that fails in the full run and passes when the wrapper names it alone.
        if (process.env.AGENT_TEST_FIXTURE_FLAKY === "1") {
            const alone = process.argv.includes("flaky.test.ts");
            const file = { file: "flaky.test.ts", passed: alone ? 1 : 0, failed: alone ? 0 : 1, skipped: 0, pending: 0, errors: 0 };
            const failures = alone ? [] : [{ name: "flaky.test.ts > waits", message: "timed out" }];
            writeFileSync(
                process.env.RISU_REPORT_RESULTS_FILE,
                JSON.stringify({
                    reason: alone ? "passed" : "failed",
                    durationMs: 1,
                    unhandledErrors: 0,
                    slowLines: [],
                    files: [{ ...file, failures }],
                }),
            );
            console.log(alone ? "OK 1 passed (1 files, 0.0s)" : "FAIL 1 failed (1 of 1 failed, 0.0s)");
            process.exit(alone ? 0 : 1);
        }
        console.log(\`fixture result: \${value}\`);
        console.log(\`slow threshold: [\${process.env.RISU_REPORT_SLOW_TESTS_MS}]\`);
        console.log(\`excluded: [\${process.argv.filter((arg) => arg.startsWith("--exclude=")).join(" ")}]\`);
        process.exitCode = value === "pass" ? 0 : 1;`,
    );
    // The scope module parses test code with the repository's TypeScript.
    symlinkSync(
        path.join(import.meta.dirname, "../node_modules/typescript"),
        path.join(root, "node_modules/typescript"),
        "dir",
    );
    /** The wrapper with exactly `args`: none of them a Vitest argument makes the run the gate. */
    const wrapper = (args: string[], mutate = false, extra: Record<string, string> = {}) =>
        spawnSync(process.execPath, ["util/agentTest.mjs", ...args], {
            cwd: root,
            encoding: "utf8",
            env: { ...env, CI: "", AGENT_TEST_FIXTURE_MUTATE: mutate ? "1" : "0", ...extra },
        });
    const runWith = (args: string[], mutate = false) =>
        wrapper(["input.test.ts", "--no-rerun", "--maxWorkers=4", ...args], mutate);
    const run = (mutate = false) => runWith(["--no-lock"], mutate);
    return { root, run, runWith, wrapper, write, git };
}

describe("the agent test result cache", () => {
    it("replays after unrelated ignored writes and reruns after an ignored source input changes", () => {
        const { run, write } = project();
        expect(run().status).toBe(0);

        for (const directory of ["node_modules", "dist", "save"]) write(`${directory}/unrelated`, "new content");
        const replay = run();
        expect(replay.status).toBe(0);
        expect(replay.stdout).toContain("[agent-test] cached result");

        write(fixture, "fail");
        const changed = run();
        expect(changed.status).toBe(1);
        expect(changed.stdout).toContain("fixture result: fail");
    });

    it("does not replay a result from a run whose ignored source input changed during execution", () => {
        const { run, write } = project();
        const mutated = run(true);
        expect(mutated.status).toBe(0);

        write(fixture, "pass");
        const restored = run();
        expect(restored.status).toBe(0);
        expect(restored.stdout).not.toContain("[agent-test] cached result");
        expect(mutated.stdout).toContain("cache inputs changed during the run, result was not saved");
    });
});

describe("the slow-test threshold the wrapper hands the reporter", () => {
    it("is the default for a plain run, the given one with --slow-tests, and none for a --no-lock run", () => {
        const { runWith } = project();
        expect(runWith([]).stdout).toContain("slow threshold: [10000]");
        expect(runWith(["--slow-tests=250"]).stdout).toContain("slow threshold: [250]");
        expect(runWith(["--no-lock", "--slow-tests"]).stdout).toContain("slow threshold: [1000]");
        expect(runWith(["--no-lock"]).stdout).toContain("slow threshold: []");
    });
});

describe("the gate's scope", () => {
    it("leaves out the other side's tests for a one-sided change, and --whole or a file filter runs as asked", () => {
        const { wrapper, runWith, write, git } = project();
        write("src/ts/feature.test.ts", `it("feature", () => {});\n`);
        write("server/src/tests/store.test.ts", `it("store", () => {});\n`);
        write("server/src/tests/boot.test.ts", `const dir = "../../../src/ts/fixtures/boot";\n`);
        git("add", "--all");
        git("commit", "--quiet", "--message", "base");
        git("checkout", "--quiet", "-b", "work");
        write("src/ts/feature.ts", "export const feature = 1;\n");

        const gate = wrapper(["--no-lock"]);
        expect(gate.status).toBe(0);
        expect(gate.stdout).toContain("[agent-test] scope: 1 changed path since ");
        expect(gate.stdout).toContain("excluded: [--exclude=server/src/tests/store.test.ts]");

        const whole = wrapper(["--no-lock", "--whole"]);
        expect(whole.stdout).toContain("[agent-test] scope: whole suite (--whole)");
        expect(whole.stdout).toContain("excluded: []");
        // Its own cache entry: the narrowed run's result is not replayed for the whole suite.
        expect(whole.stdout).not.toContain("[agent-test] cached result");
        expect(wrapper(["--no-lock"]).stdout).toContain("[agent-test] cached result");

        const filtered = runWith(["--no-lock"]);
        expect(filtered.stdout).toContain("excluded: []");
        expect(filtered.stdout).not.toContain("[agent-test] scope:");
        const refused = runWith(["--no-lock", "--whole"]);
        expect(refused.status).toBe(2);
        expect(refused.stderr).toContain("--whole is for the gate");
    });
});

describe("the rerun of failed files alone", () => {
    it("reports a file that passes alone as FLAKY, exits 0, and logs it with the tree it ran on", () => {
        const { root, wrapper } = project();
        const result = wrapper(["input.test.ts", "--no-lock"], false, { AGENT_TEST_FIXTURE_FLAKY: "1" });
        expect(result.stderr).toBe("");
        expect(result.stdout).toContain("FLAKY 1 test failed in the full run and passed when");
        expect(result.stdout).toContain("  flaky.test.ts > waits\n    timed out\n");
        expect(result.status).toBe(0);
        const logged = readFileSync(path.join(root, "node_modules/.cache/agent-test/flaky.jsonl"), "utf8");
        expect(JSON.parse(logged.trim())).toMatchObject({
            tree: expect.stringMatching(/^[0-9a-f]{40}$/),
            args: ["--tags-filter=!slow", "input.test.ts"],
            name: "flaky.test.ts > waits",
            message: "timed out",
        });
    });
});
