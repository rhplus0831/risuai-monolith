// @vitest-environment node
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";

const fixture = "src/input.local";

function project() {
    const root = mkdtempSync(path.join(tmpdir(), "agent-test-cache-"));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const env = { ...process.env, GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: "1" };
    execFileSync("git", ["init", "--quiet"], { cwd: root, env });

    const write = (file: string, text: string) => {
        const target = path.join(root, file);
        mkdirSync(path.dirname(target), { recursive: true });
        writeFileSync(target, text);
    };
    mkdirSync(path.join(root, "util/playwright"), { recursive: true });
    for (const file of [
        "agentTest.mjs",
        "agentTestResults.mjs",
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
        console.log(\`fixture result: \${value}\`);
        console.log(\`slow threshold: [\${process.env.RISU_REPORT_SLOW_TESTS_MS}]\`);
        process.exitCode = value === "pass" ? 0 : 1;`,
    );
    const runWith = (args: string[], mutate = false) =>
        spawnSync(process.execPath, ["util/agentTest.mjs", "input.test.ts", "--no-rerun", "--maxWorkers=4", ...args], {
            cwd: root,
            encoding: "utf8",
            env: { ...env, AGENT_TEST_FIXTURE_MUTATE: mutate ? "1" : "0" },
        });
    const run = (mutate = false) => runWith(["--no-lock"], mutate);
    return { run, runWith, write };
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
