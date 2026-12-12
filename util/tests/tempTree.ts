import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { onTestFinished } from "vitest";

/** Writes a fresh tree of relative paths and removes it at the end of the current test. */
export function createTempTree(prefix: string, files: Record<string, string>) {
    const root = mkdtempSync(path.join(tmpdir(), prefix));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    for (const [rel, text] of Object.entries(files)) {
        const file = path.join(root, rel);
        mkdirSync(path.dirname(file), { recursive: true });
        writeFileSync(file, text);
    }
    return root;
}
