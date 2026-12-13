// Which test files the plain gate (`pnpm test:agent` with no Vitest argument) may leave out.
//
// The suite has two sides that mostly cannot see each other: the client tests under `src/` and the
// server tests under `server/`. When every changed path is on one side, the tests of the other side
// are left out, except the ones that read the changed side. Tests outside both (`shared/`, `util/`,
// the root) always run.
//
// The change is what `pnpm check:changed` counts, found here with this module's own base (`changeBase`)
// and filter: every path that differs between the merge base with `stage` (else `origin/stage`, falling
// back to `dev` then `origin/dev` when no `stage` ref exists) and the working tree, plus untracked files.
// Paths under NEUTRAL are not counted. The whole suite runs when the change has a counted path outside
// both sides (`shared/`, `public/`, `util/`, a root file), touches both sides, or is empty; on the active
// base branch (`stage`, or `dev` when no `stage` ref exists), where a commit moves the base and so drops
// out of the change; with no `stage` or `dev` ref to compare with; and under `CI`.
//
// A test of the left-out side stays when a string literal in it names a path of the changed side (an
// import, a fixture path, a source file read as text), or when it reaches such a file through test
// code (`tests/` helpers such as `storeBackedServer.ts`, which runs the real server store for client
// tests). A path assembled from separate segments (`join(root, "server", "src")`) is not seen: write
// the path as one literal. Product code that imports the other side cannot be traced to its tests, so
// it makes the run whole.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

/**
 * The two sides. `root` holds the side's product code and tests. `names` matches a path into the side
 * as text on the other side writes it when the path is not relative to the writing file (those are
 * resolved instead): `server/src/llm/request.ts` read from the working directory, a `src/ts/...`
 * fixture directory joined to the repository root.
 */
export const SIDES = {
    client: { root: "src", names: /\bsrc\/(?:ts|lib|lang|etc)\// },
    server: { root: "server", names: /\bserver\/(?:src|assets)\// },
};

/** Changed paths that reach no Vitest test under `src/` or `server/`: guides, plans, agent settings. */
const NEUTRAL = /^(?:docs|\.claude|\.github)\//;
/** The same two rules as `isTestPath` in `testInventory.mjs`, which loads both runners' packages. */
const TEST_NAME = /\.(test|spec)\.[cm]?[jt]sx?$/;
const isTestCode = (rel) => TEST_NAME.test(rel) || rel.split("/").slice(0, -1).includes("tests");
const CODE_NAME = /\.(?:[cm]?[jt]sx?|svelte)$/;
/** A quoted relative or `src/` alias path: what an import, a mock, or `importActual` of test code looks like. */
const QUOTED_PATH = /["'`]((?:\.{1,2}|src)\/[^"'`\n]*)["'`]/g;
const SVELTE_IMPORT = /(?:from|import)\s*\(?\s*["'`]([^"'`\n]+)["'`]/g;
/** Characters that would make an excluded path a glob pattern. */
const GLOB_CHARACTERS = /[*?[\]{}()!+@]/;
/** Windows refuses a command line over 32,767 characters; elsewhere the limit is far above any suite. */
const MAX_EXCLUDES_LENGTH = process.platform === "win32" ? 30_000 : 1_000_000;

/** The side every counted changed path is on (`{ side, count }`), or why the whole suite runs (`{ whole }`). */
export function changedSide(files) {
    const counted = files.filter((file) => !NEUTRAL.test(file));
    if (counted.length === 0) return { whole: "no changed path under a source root" };
    const sideOf = (file) => Object.keys(SIDES).find((side) => file.startsWith(`${SIDES[side].root}/`));
    const outside = counted.filter((file) => !sideOf(file));
    if (outside.length > 0) {
        const more = outside.length > 1 ? ` and ${outside.length - 1} more changed paths are` : " is";
        return { whole: `${outside[0]}${more} outside src/ and server/` };
    }
    const sides = new Set(counted.map(sideOf));
    if (sides.size > 1) return { whole: "the change touches both src/ and server/" };
    return { side: [...sides][0], count: counted.length };
}

/** Whether `text`, written in the file `rel`, is a path into `side`. */
function namesSide(rel, text, { root, names }) {
    if (names.test(text)) return true;
    if (!/^\.{1,2}\//.test(text)) return false;
    const target = path.posix.normalize(path.posix.join(path.posix.dirname(rel), text));
    return target === root || target.startsWith(`${root}/`);
}

/** Whether a string literal or a template's text in the script `rel` names `side`; comments do not count. */
function literalNamesSide(rel, text, side) {
    const source = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);
    const isText = (node) =>
        ts.isStringLiteralLike(node) ||
        node.kind === ts.SyntaxKind.TemplateHead ||
        node.kind === ts.SyntaxKind.TemplateMiddle ||
        node.kind === ts.SyntaxKind.TemplateTail;
    const visit = (node) => (isText(node) && namesSide(rel, node.text, side)) || Boolean(ts.forEachChild(node, visit));
    return visit(source);
}

function importsSide(rel, text, side) {
    const specifiers = rel.endsWith(".svelte")
        ? [...text.matchAll(SVELTE_IMPORT)].map((match) => match[1])
        : ts.preProcessFile(text, true, true).importedFiles.map(({ fileName }) => fileName);
    return specifiers.some((specifier) => namesSide(rel, specifier, side));
}

/**
 * The test files of the `skipped` side to leave out and to keep when only the `changed` side changed:
 * `{ kept, excluded }`, or `{ whole }` when a product file of the skipped side imports the changed side.
 * `paths` are the skipped side's files and `read` returns a file's text (null when it cannot be read).
 */
export function sideTests({ skipped, changed, paths, read }) {
    const other = SIDES[changed];
    // Cheap first pass: only a file that mentions the other root as a path segment is parsed.
    const mentions = new RegExp(`\\b${other.root}[/"'\`]`);
    const testCode = new Map();
    const readers = [];
    for (const rel of paths) {
        if (!CODE_NAME.test(rel)) continue;
        const text = read(rel);
        if (text === null) continue;
        const test = isTestCode(rel);
        if (test) testCode.set(rel, text);
        if (!mentions.test(text)) continue;
        if (!test) {
            if (importsSide(rel, text, other)) {
                return { whole: `${rel} imports ${other.root}/ and is not test code, so its tests cannot be traced` };
            }
            // A Svelte test component is not parsed: a mention in its text counts, comments included.
        } else if (rel.endsWith(".svelte") ? other.names.test(text) : literalNamesSide(rel, text, other)) {
            readers.push(rel);
        }
    }

    // Test code that reaches a reader through other test code reads the other side too. An edge is any
    // quoted path that resolves to test code, so `vi.mock` and `importActual` targets count, and so does
    // a commented-out import: keeping a test that could have been left out costs only time.
    const byKey = new Map();
    for (const rel of testCode.keys()) {
        byKey.set(rel, rel);
        byKey.set(rel.replace(/\.[cm]?[jt]sx?$/, ""), rel);
        if (/\/index\.[cm]?[jt]sx?$/.test(rel)) byKey.set(path.posix.dirname(rel), rel);
    }
    const users = new Map();
    for (const [rel, text] of testCode) {
        for (const [, quoted] of text.matchAll(QUOTED_PATH)) {
            const specifier = quoted.split("?")[0];
            const target = specifier.startsWith("src/")
                ? specifier
                : path.posix.normalize(path.posix.join(path.posix.dirname(rel), specifier));
            const file = byKey.get(target) ?? byKey.get(target.replace(/\.[cm]?js$/, ""));
            if (!file || file === rel) continue;
            if (!users.has(file)) users.set(file, new Set());
            users.get(file).add(rel);
        }
    }
    const reaching = new Set(readers);
    const queue = [...readers];
    while (queue.length > 0) {
        for (const user of users.get(queue.pop()) ?? []) {
            if (reaching.has(user)) continue;
            reaching.add(user);
            queue.push(user);
        }
    }
    const tests = [...testCode.keys()].filter((rel) => TEST_NAME.test(rel)).sort();
    return {
        kept: tests.filter((rel) => reaching.has(rel)),
        excluded: tests.filter((rel) => !reaching.has(rel)),
    };
}

function git(root, args) {
    return execFileSync("git", args, {
        cwd: root,
        encoding: "utf8",
        maxBuffer: 1 << 28,
        stdio: ["ignore", "pipe", "pipe"],
    });
}

const split = (out) => out.split("\0").filter(Boolean);

/** The commit the change is measured from (`{ base }`), or why there is none (`{ whole }`). */
function changeBase(root) {
    let branch = null;
    try {
        branch = git(root, ["symbolic-ref", "--quiet", "HEAD"]).trim();
    } catch {
        // A detached HEAD: its own commits still differ from the base branch.
    }
    for (const [localRef, remoteRef, name] of [
        ["refs/heads/stage", "refs/remotes/origin/stage", "stage"],
        ["refs/heads/dev", "refs/remotes/origin/dev", "dev"],
    ]) {
        for (const ref of [localRef, remoteRef]) {
            try {
                const base = git(root, ["merge-base", "HEAD", ref]).trim();
                if (branch === localRef) {
                    return { whole: `on ${name}, where earlier commits are not part of the change` };
                }
                return { base };
            } catch {
                // No such ref, or no common history with it: try the next base.
            }
        }
    }
    return { whole: "no stage or dev branch to measure the change from" };
}

/**
 * What the plain gate run under `root` leaves out: `excludes` are Vitest arguments, `key` distinguishes
 * the run's cache entry, and `line` says what was decided and why.
 */
export function gateScope(root, env = process.env) {
    const whole = (reason) => ({ excludes: [], key: [], line: `scope: whole suite (${reason})` });
    if (env.CI) return whole("CI");
    try {
        const found = changeBase(root);
        if (found.whole) return whole(found.whole);
        const since = `since ${found.base.slice(0, 9)}`;
        const change = changedSide([
            ...split(git(root, ["diff", "--name-only", "--no-renames", "-z", found.base])),
            ...split(git(root, ["ls-files", "--others", "--exclude-standard", "-z"])),
        ]);
        if (change.whole) return whole(`${change.whole}; the change ${since}`);

        const skipped = change.side === "client" ? "server" : "client";
        const changedRoot = SIDES[change.side].root;
        const skippedRoot = SIDES[skipped].root;
        const tests = sideTests({
            skipped,
            changed: change.side,
            paths: split(
                git(root, ["ls-files", "--cached", "--others", "--exclude-standard", "-z", "--", skippedRoot]),
            ),
            read: (rel) => {
                try {
                    return readFileSync(path.join(root, rel), "utf8");
                } catch {
                    // Listed by git and deleted in the working tree.
                    return null;
                }
            },
        });
        if (tests.whole) return whole(tests.whole);
        const odd = tests.excluded.find((rel) => GLOB_CHARACTERS.test(rel));
        if (odd) return whole(`${odd} cannot be excluded by path: its name has glob characters`);
        const excludes = tests.excluded.map((rel) => `--exclude=${rel}`);
        if (excludes.join(" ").length > MAX_EXCLUDES_LENGTH) {
            return whole(`${excludes.length} excluded paths do not fit this platform's command line`);
        }
        const paths = `${change.count} changed ${change.count === 1 ? "path" : "paths"}`;
        return {
            excludes,
            key: [`--scope=without-${skippedRoot}`],
            line:
                `scope: ${paths} ${since}, all under ${changedRoot}/, so ${tests.excluded.length} test files under ` +
                `${skippedRoot}/ are left out and the ${tests.kept.length} that read ${changedRoot}/ stay ` +
                "(--whole runs every test)",
        };
    } catch (error) {
        return whole(`the change could not be read: ${String(error.message).split("\n")[0]}`);
    }
}
