// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { findCommand } from "./docsFind.mjs";
import { readCommand } from "./docsRead.mjs";
import { shellWords } from "./guideReads.mjs";

const roots: string[] = [];
afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tree(files: Record<string, string>) {
    const root = mkdtempSync(path.join(os.tmpdir(), "risu-docs-find-"));
    roots.push(root);
    for (const [rel, text] of Object.entries(files)) {
        const file = path.join(root, rel);
        mkdirSync(path.dirname(file), { recursive: true });
        writeFileSync(file, text);
    }
    return root;
}

describe("docs:find", () => {
    it("ranks sections by non-overlapping literal hits in their own text", () => {
        const child = "### Banana child\nLOAD\n  `[Mode]` then load [mode].\n";
        const index = "## Index match\nload [mode] banana\n";
        const first = "## Zebra match\nload [mode] banana\n";
        const second = "## Apple match\nload [mode] banana\n";
        const last = "## Last match\nload [mode] banana\n";
        const root = tree({
            "STRUCTURE.md": `# Guide map\n${index}`,
            "docs/structure/Alpha.md":
                `# Alpha\n## Parent\nload [mode] only.\n${child}` +
                `## Missing literal\nLoad m banana.\n## Missing second term\nload [mode]\n${first}${second}`,
            "docs/structure/Zeta.md": `# Zeta\n${last}`,
        });

        const { out, code } = findCommand(root, ["LoAd   [MODE]", "ana"]);
        expect(code).toBe(0);
        expect(out.split("\n").filter((line) => line.includes(" › "))).toEqual([
            `Alpha › Banana child  (3 hits, ${Buffer.byteLength(child)} bytes)`,
            `STRUCTURE › Index match  (2 hits, ${Buffer.byteLength(index)} bytes)`,
            `Alpha › Zebra match  (2 hits, ${Buffer.byteLength(first)} bytes)`,
            `Alpha › Apple match  (2 hits, ${Buffer.byteLength(second)} bytes)`,
            `Zeta › Last match  (2 hits, ${Buffer.byteLength(last)} bytes)`,
        ]);
    });

    it("caps results and snippets and prints commands that reopen the matching sections", () => {
        const headings = [
            "A heading with spaces",
            "Inspect `mode`",
            `Load '$HOME' or "default"`,
            ...Array.from({ length: 19 }, (_, index) => `Entry ${index + 1}`),
        ];
        const sections = headings.map((heading, index) => {
            const body = index === 0 ? `needle ${"long text ".repeat(30).trimEnd()}` : "needle";
            return `## ${heading}\n${body}\n`;
        });
        const rel = "docs/structure/widgets.md";
        const root = tree({ [rel]: `# Widgets\n${sections.join("")}` });

        const { out, err, code } = findCommand(root, ["needle"]);
        expect({ err, code }).toEqual({ err: "", code: 0 });
        expect(out).not.toMatch(/\bwidgets(?:\.md)?:\d+\b|^\s*"?\d+\s*[:|]/m);
        const lines = out.split("\n").filter((line) => line.trim());
        expect(lines.pop()).toMatch(/\b22\b/);
        expect(lines).toHaveLength(20 * 3);

        for (const [index, heading] of headings.slice(0, 20).entries()) {
            const [summary, excerpt, commandLine] = lines.slice(index * 3, index * 3 + 3);
            expect(summary).toBe(`widgets › ${heading}  (1 hit, ${Buffer.byteLength(sections[index])} bytes)`);
            const snippet = excerpt.trim();
            expect(snippet).toMatch(/^".+"$/);
            expect(snippet.slice(1, -1).length).toBeLessThanOrEqual(140);
            const command = shellWords(commandLine);
            expect(command).toHaveLength(4);
            expect(command.slice(0, 3)).toEqual(["pnpm", "docs:read", "widgets"]);
            if (index < 3) {
                expect(readCommand(root, command.slice(2))).toEqual({
                    out: `${rel}:${2 + index * 2}\n${sections[index]}`,
                    err: "",
                    code: 0,
                });
            }
        }
    });

    it("keeps exact and partial heading matches ahead of body hits at the result cap", () => {
        const mentions = Array.from({ length: 20 }, (_, index) => `## Example ${index + 1}\nRecord now. Record now.\n`);
        const root = tree({
            "docs/structure/writer.md":
                `# Writer\n## Brief mention\nRecord now.\n${mentions.join("")}` +
                "## When to record now\nRecord now. Record now.\n" +
                "## `Record now`\nWrite the current scene.\n",
        });

        const { out, code } = findCommand(root, ["`ReCoRd   NOW`"]);
        expect(code).toBe(0);
        const results = out.split("\n").filter((line) => line.includes(" › "));
        expect(results).toHaveLength(20);
        expect(results.slice(0, 3)).toEqual([
            expect.stringContaining("writer › `Record now`  (1 hit,"),
            expect.stringContaining("writer › When to record now  (3 hits,"),
            expect.stringContaining("writer › Example 1  (2 hits,"),
        ]);
        expect(results.some((line) => line.includes("Brief mention"))).toBe(false);
    });

    it("scopes searches to an area or one guide and distinguishes invalid arguments from misses", () => {
        const root = tree({
            "docs/structure/structured-memory/README.md": "# Memory index\narea index\n",
            "docs/structure/structured-memory/read.md": "# Read guide\nreader details\n",
            "docs/structure/structured-memory/internal/write.md": "# Write guide\nchild only --guide\n",
            "docs/structure/other.md": "# Other guide\narea index\n",
        });

        const child = findCommand(root, ["--guide", "structured-memory", "child only"]);
        expect(child.code).toBe(0);
        expect(child.out).toContain("structured-memory/internal/write › Write guide");

        const index = findCommand(root, ["--guide=structured-memory", "area index"]);
        expect(index.code).toBe(0);
        expect(index.out).toContain("structured-memory › Memory index");
        expect(index.out).not.toContain("Other guide");

        expect(findCommand(root, ["--guide=structured-memory/read", "reader details"]).code).toBe(0);
        expect(findCommand(root, ["--guide=structured-memory/read", "child only"]).code).toBe(1);

        const optionTerm = findCommand(root, ["--", "--guide"]);
        expect(optionTerm.code).toBe(0);
        expect(optionTerm.out).toContain("structured-memory/internal/write › Write guide");

        for (const args of [
            ["--guide", "missing", "child only"],
            ["child only", "--guide"],
            ["--guide=structured-memory", "--guide=structured-memory/read", "reader details"],
            ["--unknown", "child only"],
            [],
            [""],
        ]) {
            expect(findCommand(root, args).code, JSON.stringify(args)).toBe(2);
        }
    });
});
