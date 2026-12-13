// @vitest-environment node
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { changedSide, gateScope, sideTests } from "./agentTestScope.mjs";

describe("changedSide", () => {
    it("names the side when every counted path is under it, and does not count guides or agent settings", () => {
        expect(
            changedSide(["src/ts/a.ts", "src/lib/B.svelte", "docs/structure/x.md", ".claude/settings.json"]),
        ).toEqual({
            side: "client",
            count: 2,
        });
        expect(changedSide(["server/src/data/store.ts"])).toEqual({ side: "server", count: 1 });
    });

    it("asks for the whole suite when a path is outside both sides, both sides changed, or nothing counts", () => {
        expect(changedSide(["src/ts/a.ts", "shared/chats.ts", "public/sw.js"]).whole).toBe(
            "shared/chats.ts and 1 more changed paths are outside src/ and server/",
        );
        expect(changedSide(["server/src/a.ts", "package.json"]).whole).toBe("package.json is outside src/ and server/");
        // A root guide is counted: tests outside `util/` are free to read one.
        expect(changedSide(["src/ts/a.ts", "README.md"]).whole).toContain("README.md is outside");
        expect(changedSide(["src/ts/a.ts", "server/src/a.ts"]).whole).toBe("the change touches both src/ and server/");
        expect(changedSide(["docs/plans/x.md"]).whole).toBe("no changed path under a source root");
        expect(changedSide([]).whole).toBe("no changed path under a source root");
    });
});

/** `sideTests` for the client side over an in-memory tree, as a server-only change asks. */
function clientTests(files: Record<string, string>) {
    return sideTests({
        skipped: "client",
        changed: "server",
        paths: Object.keys(files),
        read: (rel: string) => files[rel] ?? null,
    });
}

describe("sideTests", () => {
    it("keeps a test whose string literal names the other side, however the path is written", () => {
        const result = clientTests({
            "src/ts/network/imports.test.ts": `import { hub } from "../../../server/src/jobs/channel.ts";`,
            "src/ts/process/reads.test.ts": `const text = readFileSync("server/src/llm/request.ts", "utf8");`,
            "src/ts/process/template.test.ts":
                "const load = (name: string) => import(`../../../server/src/data/${name}.ts`);",
            "src/ts/process/joined.test.ts": `const dir = path.resolve(import.meta.dirname, "../../../server", "src");`,
            "src/ts/process/rooted.test.ts": "const file = `${REPO_ROOT}/server/src/tests/fixtures/a.json`;",
            // A comment is not a literal, and neither literal below is a path into the server.
            "src/ts/process/comment.test.ts": `// mirrors \`server/src/llm/request.ts\`\nit("x", () => {});`,
            "src/ts/process/local.test.ts": `import { kinds } from "./serverKinds.ts";\nconst word = "server";`,
        });
        expect(result.kept).toEqual([
            "src/ts/network/imports.test.ts",
            "src/ts/process/joined.test.ts",
            "src/ts/process/reads.test.ts",
            "src/ts/process/rooted.test.ts",
            "src/ts/process/template.test.ts",
        ]);
        expect(result.excluded).toEqual(["src/ts/process/comment.test.ts", "src/ts/process/local.test.ts"]);
    });

    it("keeps a test that reaches a reader through test helpers, mocks and the src alias included", () => {
        const result = clientTests({
            "src/ts/storage/tests/realServer.ts": `export const load = () => import("../../../../server/src/data/store.ts");`,
            "src/ts/storage/tests/harness.ts": `export { load } from "./realServer";`,
            "src/ts/storage/tests/direct.test.ts": `import { load } from "./realServer.ts";`,
            "src/ts/storage/tests/chained.test.ts": `import { load } from "./harness";`,
            "src/lib/View.test.ts": `import { load } from "src/ts/storage/tests/harness";`,
            "src/lib/Mocked.test.ts": `vi.mock("src/ts/storage/client", () => vi.importActual("../ts/storage/tests/harness.ts"));`,
            "src/lib/Plain.test.ts": `import { helper } from "../ts/storage/tests/other";`,
            "src/ts/storage/tests/other.ts": `export const helper = 1;`,
        });
        expect(result.kept).toEqual([
            "src/lib/Mocked.test.ts",
            "src/lib/View.test.ts",
            "src/ts/storage/tests/chained.test.ts",
            "src/ts/storage/tests/direct.test.ts",
        ]);
        expect(result.excluded).toEqual(["src/lib/Plain.test.ts"]);
    });

    it("asks for the whole suite when product code imports the other side, and not for a mention", () => {
        const tests = { "src/ts/a.test.ts": `it("a", () => {});` };
        expect(
            clientTests({ ...tests, "src/ts/feature.ts": `import { store } from "../../server/src/data/store.ts";` })
                .whole,
        ).toBe("src/ts/feature.ts imports server/ and is not test code, so its tests cannot be traced");
        expect(
            clientTests({
                ...tests,
                "src/lib/View.svelte": `<script lang="ts">\n    import { store } from "../../server/src/data/store.ts";\n</script>`,
            }).whole,
        ).toContain("src/lib/View.svelte imports server/");
        expect(
            clientTests({
                ...tests,
                "src/ts/feature.ts": `// see \`server/src/data/store.ts\`\nexport const route = "server/src/data";`,
                "src/lib/View.svelte": `<!-- the job lives in server/src/jobs/channel.ts -->\n<p>ok</p>`,
            }),
        ).toEqual({ kept: [], excluded: ["src/ts/a.test.ts"] });
    });

    it("reads the server side the same way for a client-only change", () => {
        const files: Record<string, string> = {
            "server/src/tests/fixtures.test.ts": `const dir = path.resolve(import.meta.dirname, "../../../src/ts/storage/tests/fixtures/boot");`,
            "server/src/tests/rooted.test.ts": `const dir = path.join(REPO_ROOT, "src/lib/Others");`,
            // The server's own `src/` is not the client.
            "server/src/tests/own.test.ts": `import { app } from "../app.ts";\nconst file = "server/src/main.ts";`,
        };
        expect(
            sideTests({
                skipped: "server",
                changed: "client",
                paths: Object.keys(files),
                read: (rel: string) => files[rel],
            }),
        ).toEqual({
            kept: ["server/src/tests/fixtures.test.ts", "server/src/tests/rooted.test.ts"],
            excluded: ["server/src/tests/own.test.ts"],
        });
    });
});

/** A repository whose `dev` holds one client test, two server tests (one reads a client fixture), and a shared file. */
function repository() {
    const root = mkdtempSync(path.join(tmpdir(), "agent-test-scope-"));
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
    const write = (file: string, text: string) => {
        mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
        writeFileSync(path.join(root, file), text);
    };
    const commit = (message: string) => {
        git("add", "--all");
        git("commit", "--quiet", "--message", message);
    };
    git("init", "--quiet", "--initial-branch=dev");
    write("src/ts/feature.ts", "export const feature = 1;\n");
    write("src/ts/feature.test.ts", `it("feature", () => {});\n`);
    write("server/src/store.ts", "export const store = 1;\n");
    write("server/src/tests/store.test.ts", `it("store", () => {});\n`);
    write("server/src/tests/boot.test.ts", `const dir = "../../../src/ts/fixtures/boot";\n`);
    write("shared/chats.ts", "export const chats = 1;\n");
    commit("base");
    return { root, git, write, commit };
}

describe("gateScope", () => {
    it("leaves out the other side's tests for a one-sided branch, committed and untracked work counted", () => {
        const { root, git, write, commit } = repository();
        git("checkout", "--quiet", "-b", "work");
        write("src/ts/feature.ts", "export const feature = 2;\n");
        write("docs/structure/guide.md", "# Guide\n");
        commit("client change");
        write("src/ts/added.ts", "export const added = 1;\n");

        const scope = gateScope(root, {});
        commit("the untracked file");
        expect(scope.excludes).toEqual(["--exclude=server/src/tests/store.test.ts"]);
        expect(scope.key).toEqual(["--scope=without-server"]);
        expect(scope.line).toMatch(
            /^scope: 2 changed paths since [0-9a-f]{9}, all under src\/, so 1 test files under server\/ are left out and the 1 that read src\/ stay \(--whole runs every test\)$/,
        );

        git("checkout", "--quiet", "dev");
        git("checkout", "--quiet", "-b", "server-work");
        write("server/src/store.ts", "export const store = 2;\n");
        expect(gateScope(root, {})).toMatchObject({
            excludes: ["--exclude=src/ts/feature.test.ts"],
            key: ["--scope=without-src"],
        });
    });

    it("runs the whole suite on dev, under CI, without a dev branch, and for a change that reaches both sides", () => {
        const { root, git, write, commit } = repository();
        const whole = (reason: RegExp, env = {}) => {
            const scope = gateScope(root, env);
            expect(scope.line).toMatch(reason);
            expect(scope).toMatchObject({ excludes: [], key: [] });
        };
        // On `dev` an uncommitted one-sided change is not the whole change: a commit made a moment ago is in the base.
        write("src/ts/feature.ts", "export const feature = 2;\n");
        whole(/^scope: whole suite \(on dev, /);

        git("checkout", "--quiet", "-b", "work");
        whole(/^scope: whole suite \(CI\)$/, { CI: "1" });
        write("shared/chats.ts", "export const chats = 2;\n");
        whole(/^scope: whole suite \(shared\/chats\.ts is outside src\/ and server\/; the change since [0-9a-f]{9}\)$/);

        commit("work");
        git("branch", "--quiet", "-D", "dev");
        whole(/^scope: whole suite \(no stage or dev branch to measure the change from\)$/);
    });

    it("measures changes on dev against stage when stage exists, and runs the whole suite on stage itself", () => {
        const { root, git, write, commit } = repository();
        git("branch", "--quiet", "stage");

        // On `dev` at the same commit as `stage`, an uncommitted client edit narrows to the client side.
        write("src/ts/feature.ts", "export const feature = 2;\n");
        expect(gateScope(root, {})).toMatchObject({
            excludes: ["--exclude=server/src/tests/store.test.ts"],
            key: ["--scope=without-server"],
        });

        // A committed server edit plus an uncommitted client edit on `dev` spans both sides since `stage`.
        git("checkout", "--", "src/ts/feature.ts");
        write("server/src/store.ts", "export const store = 2;\n");
        commit("server change on dev");
        write("src/ts/feature.ts", "export const feature = 2;\n");
        const bothSides = gateScope(root, {});
        expect(bothSides).toMatchObject({ excludes: [], key: [] });
        expect(bothSides.line).toMatch(
            /^scope: whole suite \(the change touches both src\/ and server\/; the change since [0-9a-f]{9}\)$/,
        );

        // Once `stage` fast-forwards to `dev`, a fresh uncommitted server edit on `dev` narrows to the server side.
        commit("client change on dev");
        git("branch", "--quiet", "-f", "stage", "dev");
        write("server/src/store.ts", "export const store = 3;\n");
        expect(gateScope(root, {})).toMatchObject({
            excludes: ["--exclude=src/ts/feature.test.ts"],
            key: ["--scope=without-src"],
        });

        // On `stage` directly, even a one-sided uncommitted edit runs the whole suite.
        git("checkout", "--quiet", "stage");
        const onStage = gateScope(root, {});
        expect(onStage).toMatchObject({ excludes: [], key: [] });
        expect(onStage.line).toMatch(/^scope: whole suite \(on stage, /);
    });
});
