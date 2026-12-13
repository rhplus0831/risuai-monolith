// @vitest-environment node
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { devNull, tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";

const fixture = "src/input.local";

function project(runner: "stub" | "vitest" = "stub") {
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
        "agentTestReporter.ts",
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
    if (runner === "vitest") {
        mkdirSync(path.join(root, "node_modules"), { recursive: true });
        symlinkSync(
            path.join(import.meta.dirname, "../node_modules/vitest"),
            path.join(root, "node_modules/vitest"),
            "dir",
        );
        write("vitest.config.ts", 'export default { test: { tags: [{ name: "slow" }] } };');
    } else {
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
        console.log(\`excluded: [\${process.argv.filter((arg) => arg.startsWith("--exclude=")).join(" ")}]\`);
        process.exitCode = value === "pass" ? 0 : 1;`,
        );
    }
    // The scope module parses test code with the repository's TypeScript.
    symlinkSync(
        path.join(import.meta.dirname, "../node_modules/typescript"),
        path.join(root, "node_modules/typescript"),
        "dir",
    );
    /** The wrapper with exactly `args`: none of them a Vitest argument makes the run the gate. */
    const wrapper = (args: string[], mutate = false) =>
        spawnSync(process.execPath, ["util/agentTest.mjs", ...args], {
            cwd: root,
            encoding: "utf8",
            env: { ...env, CI: "", AGENT_TEST_FIXTURE_MUTATE: mutate ? "1" : "0" },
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

    it("replays across doc-inert edits and invalidates on non-inert documentation or code-tree markdown edits", () => {
        const { run, write } = project();
        expect(run().status).toBe(0);

        for (const doc of ["docs/structure/guide.md", "docs/plan/notes.md", "STRUCTURE.md"]) {
            write(doc, `# updated ${doc}\n`);
            const replay = run();
            expect(replay.status).toBe(0);
            expect(replay.stdout).toContain("[agent-test] cached result");
        }

        write("docs/structure/ownership.json", '{"guides": {}}\n');
        const ownershipChange = run();
        expect(ownershipChange.status).toBe(0);
        expect(ownershipChange.stdout).not.toContain("[agent-test] cached result");

        write("src/fixtures/sample.md", "# fixture\n");
        const fixtureChange = run();
        expect(fixtureChange.status).toBe(0);
        expect(fixtureChange.stdout).not.toContain("[agent-test] cached result");
    });

    it("keeps multiple cache entries and replays across linked git worktrees", () => {
        const { root, run, write, git } = project();
        write("src/state.ts", "export const state = 'state-A';\n");
        git("add", "--all");
        git("commit", "--quiet", "--message", "state A");

        const firstA = run();
        expect(firstA.status).toBe(0);
        expect(firstA.stdout).not.toContain("[agent-test] cached result");

        write("src/state.ts", "export const state = 'state-BB';\n");
        const firstB = run();
        expect(firstB.status).toBe(0);
        expect(firstB.stdout).not.toContain("[agent-test] cached result");

        write("src/state.ts", "export const state = 'state-A';\n");
        const replayA = run();
        expect(replayA.status).toBe(0);
        expect(replayA.stdout).toContain("[agent-test] cached result");

        const wtContainer = mkdtempSync(path.join(tmpdir(), "agent-test-worktree-"));
        const wtRoot = path.join(wtContainer, "wt");
        onTestFinished(() => rmSync(wtContainer, { recursive: true, force: true }));
        git("worktree", "add", "--quiet", "--detach", wtRoot, "HEAD");

        // Give the linked worktree its own node_modules so replay cannot come from a shared local cache directory.
        mkdirSync(path.join(wtRoot, "node_modules"), { recursive: true });
        symlinkSync(path.join(root, "node_modules/vitest"), path.join(wtRoot, "node_modules/vitest"), "dir");
        symlinkSync(path.join(root, "node_modules/typescript"), path.join(wtRoot, "node_modules/typescript"), "dir");
        writeFileSync(path.join(wtRoot, fixture), "pass");

        const wtReplay = spawnSync(
            process.execPath,
            ["util/agentTest.mjs", "input.test.ts", "--no-rerun", "--maxWorkers=4", "--no-lock"],
            {
                cwd: wtRoot,
                encoding: "utf8",
                env: {
                    ...process.env,
                    CI: "",
                    GIT_CONFIG_GLOBAL: devNull,
                    GIT_CONFIG_NOSYSTEM: "1",
                    AGENT_TEST_FIXTURE_MUTATE: "0",
                },
            },
        );
        expect(wtReplay.status).toBe(0);
        expect(wtReplay.stdout).toContain("[agent-test] cached result");
    });

    it("invalidates cached --changed results when HEAD advances by committing", () => {
        const { wrapper, write, git } = project("vitest");
        write("a.ts", "export const value = 1;\n");
        write(
            "a.test.ts",
            'import { expect, it } from "vitest"; import { value } from "./a"; it("reads value", () => { expect(value).toBeGreaterThan(0); });\n',
        );
        git("add", "--all");
        git("commit", "--quiet", "--message", "base");

        write("a.ts", "export const value = 200;\n");
        const runChanged = () => wrapper(["--changed", "--no-lock", "--maxWorkers=1"]);

        const first = runChanged();
        expect(first.status).toBe(0);
        expect(first.stdout).toContain("OK 1 passed");
        expect(first.stdout).not.toContain("[agent-test] cached result");

        const replay = runChanged();
        expect(replay.status).toBe(0);
        expect(replay.stdout).toContain("[agent-test] cached result");
        expect(replay.stdout).toContain("OK 1 passed");

        git("add", "--all");
        git("commit", "--quiet", "--message", "commit change");

        const afterCommit = runChanged();
        expect(afterCommit.status).toBe(0);
        expect(afterCommit.stdout).not.toContain("[agent-test] cached result");
        expect(afterCommit.stdout).toContain("EMPTY");
    });

    it("skips the whole-suite lock when --changed is passed", async () => {
        const { root, wrapper, write, git } = project();
        const blocker = createServer();
        const port = await new Promise<number>((done, fail) => {
            blocker.once("error", fail);
            blocker.listen(0, "127.0.0.1", () => {
                const address = blocker.address();
                done(typeof address === "object" && address ? address.port : 0);
            });
        });
        onTestFinished(() => new Promise<void>((done) => blocker.close(() => done())));

        // Point the temp copy of the wrapper at the ephemeral blocker port with a tiny timeout so
        // taking the lock is observable without touching the real GATE_LOCK_PORT (6198).
        const wrapperPath = path.join(root, "util/agentTest.mjs");
        const wrapperSource = readFileSync(wrapperPath, "utf8")
            .replace("const GATE_LOCK_PORT = 6198;", `const GATE_LOCK_PORT = ${port};`)
            .replace("const GATE_LOCK_WAIT_MS = 15 * 60_000;", "const GATE_LOCK_WAIT_MS = 50;")
            .replace("await sleep(2000);", "await sleep(10);");
        writeFileSync(wrapperPath, wrapperSource);

        write(
            "node_modules/vitest/node.mjs",
            `export const parseCLI = (argv) => ({ filter: [], options: { changed: argv.includes("--changed") } });`,
        );
        git("add", "--all");
        git("commit", "--quiet", "--message", "base");

        const withChanged = wrapper(["--changed"]);
        expect(withChanged.status).toBe(0);
        expect(withChanged.stdout).not.toContain(`port ${port} held`);

        const wholeRun = wrapper([]);
        expect(wholeRun.status).toBe(0);
        expect(wholeRun.stdout).toContain(`port ${port} held`);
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

// Each child is a fresh process. An ignored marker changes only the second child's behavior.
const retryFixture = `
    import { existsSync, writeFileSync } from "node:fs";
    import { beforeAll, describe, it } from "vitest";
    const retry = existsSync("node_modules/attempt");
    writeFileSync("node_modules/attempt", "1");
`;

describe("the final Vitest verdict", () => {
    it("distinguishes empty selections from failed selections and a passing run", () => {
        const { wrapper, write } = project("vitest");
        write("present.test.ts", 'import { it } from "vitest"; it("present", () => {});');
        const run = (...args: string[]) => wrapper(["--no-lock", "--maxWorkers=1", ...args]);
        const missed = run("missing.test.ts");
        expect(missed.status).toBe(1);
        expect(missed.stdout).toContain("FAIL no test files matched");
        const allowed = run("missing.test.ts", "--passWithNoTests");
        expect(allowed.status).toBe(0);
        expect(allowed.stdout).toContain("EMPTY no test files matched");
        const filtered = run("present.test.ts", "-t", "absent");
        expect(filtered.status).toBe(0);
        expect(filtered.stdout).toContain("EMPTY 0 passed, 1 skipped");
    });

    function withBrokenTeardown(test: string, stage: "initial" | "retry") {
        const { wrapper, write } = project("vitest");
        write(
            "vitest.config.ts",
            'export default { test: { tags: [{ name: "slow" }], globalSetup: ["./setup.mjs"] } };',
        );
        write(
            "setup.mjs",
            `import { existsSync } from "node:fs";
            const retry = existsSync("node_modules/attempt");
            export function teardown() {
                if (retry !== ${stage === "retry"}) return;
                process.stdout.write("cleanup context");
                process.stderr.write("cleanup diagnostic");
                throw new Error("disposal rejected");
            }`,
        );
        write("case.test.ts", retryFixture + test);
        const run = () => wrapper(["case.test.ts", "--no-lock", "--maxWorkers=1"]);
        const first = run();
        const replay = run();
        expect(replay.stdout).toContain("cached result");
        return [first, replay];
    }

    it("reports a late global teardown error on the first run and cache replay", () => {
        for (const result of withBrokenTeardown('it("present", () => {});', "initial")) {
            expect(result.status).toBe(1);
            expect(result.stdout).toContain("cleanup context\nFAIL Vitest exited with code 1 after reporting 1 passed");
            expect(result.stdout).toContain("cleanup diagnostic");
            expect(result.stdout).toContain("disposal rejected");
            expect(result.stdout).not.toContain("OK 1 passed");
        }
    });

    it.each(["initial", "retry"] as const)("keeps the failure when %s teardown also fails", (stage) => {
        const test = 'it("target", () => { if (!retry) throw new Error("original failure"); });';
        for (const result of withBrokenTeardown(test, stage)) {
            expect(result.status).toBe(1);
            expect(result.stdout).toContain("original failure");
            expect(result.stdout).toContain("cleanup context\n");
            expect(result.stdout).toContain("cleanup diagnostic");
            expect(result.stdout).toContain("disposal rejected");
            expect(result.stdout).toContain("FAIL 1 failed");
            expect(result.stdout).not.toContain("FLAKY");
        }
    });
});

describe("the rerun of failed files alone", () => {
    it("caches a genuine recovery and logs only the task that passed again", () => {
        const { root, wrapper, write } = project("vitest");
        write(
            "flaky.test.ts",
            retryFixture +
                `
            it("waits", () => { if (!retry) throw new Error("timed out"); });
            it.skip("unrelated", () => {});
        `,
        );
        const run = () => wrapper(["flaky.test.ts", "--no-lock", "--maxWorkers=1"]);
        const result = run();
        expect(result.stdout).toContain("FLAKY 1 test failed in the full run and passed when");
        expect(result.stdout).toContain("  flaky.test.ts > waits\n    timed out\n");
        expect(result.status).toBe(0);
        const replay = run();
        expect(replay.status).toBe(0);
        expect(replay.stdout).toContain("cached result");
        expect(replay.stdout).toContain("FLAKY 1 test");
        const logged = readFileSync(path.join(root, "node_modules/.cache/agent-test/flaky.jsonl"), "utf8");
        expect(JSON.parse(logged.trim())).toMatchObject({
            tree: expect.stringMatching(/^[0-9a-f]{40}$/),
            args: ["--tags-filter=!slow", "flaky.test.ts", "--maxWorkers=1"],
            name: "flaky.test.ts > waits",
            message: "timed out",
        });
    });

    it("keeps skipped failures red on retry and replay even when a sibling passes", () => {
        const { wrapper, write } = project("vitest");
        write(
            "mixed.test.ts",
            retryFixture +
                `
            it.skipIf(retry)("original", () => { throw new Error("lost failure"); });
            describe.skipIf(retry)("initial suite", () => {
                beforeAll(() => { throw new Error("setup failed"); });
                it("child", () => {});
            });
            it.skipIf(!retry)("other", () => {});
        `,
        );
        const run = () => wrapper(["mixed.test.ts", "--no-lock", "--maxWorkers=1"]);
        const first = run();
        const replay = run();
        expect(replay.stdout).toContain("cached result");
        for (const result of [first, replay]) {
            expect(result.status).toBe(1);
            expect(result.stdout).toContain("mixed.test.ts > original");
            expect(result.stdout).toContain("setup failed");
            expect(result.stdout).not.toContain("FLAKY");
            expect(result.stdout).toContain("FAIL 1 failed");
        }
    });

    it.each([
        [
            "another declaration",
            `
            if (!retry) it("same", () => { throw new Error("original"); });
            it("same", () => {});
            if (retry) it("replacement", () => {});
        `,
        ],
        [
            "a different row",
            `
            it.each(retry ? [true, true] : [false, true])("same", ok => {
                if (!ok) throw new Error("original");
            });
        `,
        ],
    ])("keeps the original failure when %s inherits its title and ID", (_, cases) => {
        const { wrapper, write } = project("vitest");
        write("same.test.ts", retryFixture + cases);
        const result = wrapper(["same.test.ts", "--no-lock", "--maxWorkers=1"]);
        expect(result.status).toBe(1);
        expect(result.stdout).toContain("original");
        expect(result.stdout).not.toContain("FLAKY");
    });

    it.each([".", "nested"])("retries just the selected line under root %s", (directory) => {
        const { root, wrapper, write } = project("vitest");
        const first = retryFixture + 'it("excluded", () => { throw new Error("excluded sibling"); });\n';
        const file = path.join(directory, "line.test.ts");
        write(file, first + 'it("target", () => { if (!retry) throw new Error("first attempt"); });');
        const result = wrapper([
            "--root",
            directory,
            "--config",
            path.join(root, "vitest.config.ts"),
            `${file}:${first.split("\n").length}`,
            "--no-lock",
            "--maxWorkers=1",
        ]);
        expect(result.status).toBe(0);
        expect(result.stdout).toContain("line.test.ts > target");
        expect(result.stdout).toContain("FLAKY 1 test");
        expect(result.stdout).not.toContain("excluded sibling");
    });
});
