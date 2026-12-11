import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { language } from "src/lang";

const alerts = vi.hoisted(() => ({
    confirm: vi.fn(async (_msg: string) => false),
}));

vi.mock("src/ts/alert", async () =>
    (await import("src/ts/tests/alertMock")).createAlertMock({
        alertConfirm: alerts.confirm,
    }),
);

import { FileSystemClient } from "../filesystemclient";

type FakeNode = { kind: "file"; content: string } | { kind: "dir"; children: Map<string, FakeNode> };

function makeNotFoundError(message: string) {
    return new DOMException(message, "NotFoundError");
}

function makeTypeMismatchError(message: string) {
    return new DOMException(message, "TypeMismatchError");
}

function createFakeFileHandle(name: string, node: Extract<FakeNode, { kind: "file" }>): FileSystemFileHandle {
    return {
        kind: "file",
        name,
        async getFile() {
            const bytes = new TextEncoder().encode(node.content);
            return new File([bytes], name, { type: "text/plain" });
        },
        async createWritable() {
            let next = "";
            return {
                async write(chunk: unknown) {
                    if (typeof chunk === "string") {
                        next += chunk;
                    } else if (chunk instanceof ArrayBuffer) {
                        next += new TextDecoder().decode(chunk);
                    } else if (ArrayBuffer.isView(chunk)) {
                        next += new TextDecoder().decode(chunk);
                    } else if (chunk && typeof chunk === "object" && "data" in chunk) {
                        const data = (chunk as { data: unknown }).data;
                        next += typeof data === "string" ? data : String(data ?? "");
                    }
                },
                async close() {
                    node.content = next;
                },
            } as unknown as FileSystemWritableFileStream;
        },
    } as unknown as FileSystemFileHandle;
}

function createFakeDirHandle(name: string, node: Extract<FakeNode, { kind: "dir" }>): FileSystemDirectoryHandle {
    return {
        kind: "directory",
        name,
        async getDirectoryHandle(childName: string, options?: { create?: boolean }) {
            const existing = node.children.get(childName);
            if (!existing) {
                if (options?.create) {
                    const created: Extract<FakeNode, { kind: "dir" }> = { kind: "dir", children: new Map() };
                    node.children.set(childName, created);
                    return createFakeDirHandle(childName, created);
                }
                throw makeNotFoundError(`Directory not found: ${childName}`);
            }
            if (existing.kind !== "dir") {
                throw makeTypeMismatchError(`Not a directory: ${childName}`);
            }
            return createFakeDirHandle(childName, existing);
        },
        async getFileHandle(childName: string, options?: { create?: boolean }) {
            const existing = node.children.get(childName);
            if (!existing) {
                if (options?.create) {
                    const created: Extract<FakeNode, { kind: "file" }> = { kind: "file", content: "" };
                    node.children.set(childName, created);
                    return createFakeFileHandle(childName, created);
                }
                throw makeNotFoundError(`File not found: ${childName}`);
            }
            if (existing.kind !== "file") {
                throw makeTypeMismatchError(`Not a file: ${childName}`);
            }
            return createFakeFileHandle(childName, existing);
        },
        async removeEntry(childName: string) {
            if (!node.children.has(childName)) {
                throw makeNotFoundError(`Entry not found: ${childName}`);
            }
            node.children.delete(childName);
        },
        async *entries() {
            for (const [childName, child] of node.children.entries()) {
                yield [
                    childName,
                    child.kind === "dir"
                        ? createFakeDirHandle(childName, child)
                        : createFakeFileHandle(childName, child),
                ] as [string, FileSystemHandle];
            }
        },
    } as unknown as FileSystemDirectoryHandle;
}

function createFakeFs(initial: Record<string, string> = {}) {
    const root: Extract<FakeNode, { kind: "dir" }> = { kind: "dir", children: new Map() };
    const setFile = (path: string, content: string) => {
        const parts = path.split("/").filter(Boolean);
        const fileName = parts.pop()!;
        let dir = root;
        for (const part of parts) {
            let next = dir.children.get(part);
            if (!next) {
                next = { kind: "dir", children: new Map() };
                dir.children.set(part, next);
            }
            dir = next as Extract<FakeNode, { kind: "dir" }>;
        }
        dir.children.set(fileName, { kind: "file", content });
    };
    const readFile = (path: string): string | undefined => {
        const parts = path.split("/").filter(Boolean);
        let cur: FakeNode = root;
        for (const part of parts) {
            if (cur.kind !== "dir") return undefined;
            const next = cur.children.get(part);
            if (!next) return undefined;
            cur = next;
        }
        return cur.kind === "file" ? cur.content : undefined;
    };
    const hasDir = (path: string): boolean => {
        const parts = path.split("/").filter(Boolean);
        let cur: FakeNode = root;
        for (const part of parts) {
            if (cur.kind !== "dir") return false;
            const next = cur.children.get(part);
            if (!next) return false;
            cur = next;
        }
        return cur.kind === "dir";
    };
    for (const [path, content] of Object.entries(initial)) {
        setFile(path, content);
    }
    const handle = createFakeDirHandle("root", root);
    return { handle, readFile, hasDir, setFile };
}

async function openClient(
    initial: Record<string, string>,
    confirm?: (tool: string, action: string) => Promise<boolean>,
) {
    const fs = createFakeFs(initial);
    vi.stubGlobal(
        "showDirectoryPicker",
        vi.fn(async () => fs.handle),
    );
    const client = confirm ? new FileSystemClient({ confirm }) : new FileSystemClient();
    await client.checkHandshake();
    return { client, fs };
}

beforeEach(() => {
    alerts.confirm.mockReset();
    alerts.confirm.mockResolvedValue(false);
});

afterEach(() => {
    vi.unstubAllGlobals();
});

describe("filesystem tool advertisement", () => {
    it("omits directory watching and dispatches every advertised tool without prompting when no directory is picked", async () => {
        const confirm = vi.fn(async () => false);
        const client = new FileSystemClient({ confirm });
        const tools = await client.getToolList();
        expect(tools.map((tool) => tool.name)).not.toContain("fs_watch_directory");
        expect(tools).toHaveLength(11);
        for (const tool of tools) {
            // No directory was picked: implemented tools report that failure, never unknown-tool dispatch or prompts.
            const answer = await client.callTool(tool.name, {
                path: "test.txt",
                source: "test.txt",
                destination: "copy.txt",
                content: "test",
            });
            expect(answer.length, tool.name).toBeGreaterThan(0);
            expect(JSON.stringify(answer), tool.name).not.toContain("Unknown tool:");
        }
        expect(confirm).not.toHaveBeenCalled();
    });
});

describe("filesystem destructive operation confirmation", () => {
    it("prompts before fs_delete_file and keeps the file when declined", async () => {
        const confirm = vi.fn(async () => false);
        const { client, fs } = await openClient({ "notes.txt": "keep me" }, confirm);

        const denied = await client.callTool("fs_delete_file", { path: "notes.txt" });
        expect(denied).toEqual([{ type: "text", text: "Access denied by user." }]);
        expect(confirm).toHaveBeenCalledTimes(1);
        expect(confirm).toHaveBeenCalledWith("fs_delete_file", 'delete file "notes.txt"');
        expect(fs.readFile("notes.txt")).toBe("keep me");

        confirm.mockResolvedValueOnce(true);
        const allowed = await client.callTool("fs_delete_file", { path: "notes.txt" });
        expect(allowed).toEqual([{ type: "text", text: "Successfully deleted: notes.txt" }]);
        expect(confirm).toHaveBeenCalledTimes(2);
        expect(fs.readFile("notes.txt")).toBeUndefined();
    });

    it("writes new files without prompting, and confirms before overwriting existing files in fs_write_file", async () => {
        const confirm = vi.fn(async () => false);
        const { client, fs } = await openClient(
            { "notes.txt": "original", "sub/existing.txt": "sub original" },
            confirm,
        );

        const createRoot = await client.callTool("fs_write_file", { path: "new.txt", content: "fresh" });
        expect(createRoot).toEqual([{ type: "text", text: "Successfully wrote 5 characters to new.txt" }]);
        const createNested = await client.callTool("fs_write_file", { path: "nested/child.txt", content: "nested" });
        expect(createNested).toEqual([{ type: "text", text: "Successfully wrote 6 characters to nested/child.txt" }]);
        expect(confirm).not.toHaveBeenCalled();
        expect(fs.readFile("new.txt")).toBe("fresh");
        expect(fs.readFile("nested/child.txt")).toBe("nested");

        const deniedOverwrite = await client.callTool("fs_write_file", {
            path: "sub/existing.txt",
            content: "clobbered",
        });
        expect(deniedOverwrite).toEqual([{ type: "text", text: "Access denied by user." }]);
        expect(confirm).toHaveBeenCalledTimes(1);
        expect(confirm).toHaveBeenCalledWith("fs_write_file", 'overwrite existing file "sub/existing.txt"');
        expect(fs.readFile("sub/existing.txt")).toBe("sub original");

        confirm.mockResolvedValueOnce(true);
        const allowedOverwrite = await client.callTool("fs_write_file", { path: "notes.txt", content: "updated" });
        expect(allowedOverwrite).toEqual([{ type: "text", text: "Successfully wrote 7 characters to notes.txt" }]);
        expect(confirm).toHaveBeenCalledTimes(2);
        expect(confirm).toHaveBeenLastCalledWith("fs_write_file", 'overwrite existing file "notes.txt"');
        expect(fs.readFile("notes.txt")).toBe("updated");
    });

    it("copies to new destinations without prompting, and confirms before overwriting existing destinations in fs_copy_file", async () => {
        const confirm = vi.fn(async () => false);
        const { client, fs } = await openClient({ "src.txt": "source", "dst.txt": "dest" }, confirm);

        const newCopy = await client.callTool("fs_copy_file", { source: "src.txt", destination: "fresh-copy.txt" });
        expect(newCopy).toEqual([{ type: "text", text: "Successfully copied src.txt to fresh-copy.txt" }]);
        expect(confirm).not.toHaveBeenCalled();
        expect(fs.readFile("fresh-copy.txt")).toBe("source");

        const deniedOverwrite = await client.callTool("fs_copy_file", { source: "src.txt", destination: "dst.txt" });
        expect(deniedOverwrite).toEqual([{ type: "text", text: "Access denied by user." }]);
        expect(confirm).toHaveBeenCalledTimes(1);
        expect(confirm).toHaveBeenCalledWith("fs_copy_file", 'overwrite existing file "dst.txt"');
        expect(fs.readFile("dst.txt")).toBe("dest");

        confirm.mockResolvedValueOnce(true);
        const allowedOverwrite = await client.callTool("fs_copy_file", { source: "src.txt", destination: "dst.txt" });
        expect(allowedOverwrite).toEqual([{ type: "text", text: "Successfully copied src.txt to dst.txt" }]);
        expect(confirm).toHaveBeenCalledTimes(2);
        expect(fs.readFile("dst.txt")).toBe("source");
        expect(fs.readFile("src.txt")).toBe("source");
    });

    it("prompts once for fs_move_file (indicating overwrite when destination exists) and leaves files untouched if declined", async () => {
        const confirm = vi.fn(async () => false);
        const { client, fs } = await openClient({ "a.txt": "alpha", "existing.txt": "old" }, confirm);

        const deniedNew = await client.callTool("fs_move_file", { source: "a.txt", destination: "b.txt" });
        expect(deniedNew).toEqual([{ type: "text", text: "Access denied by user." }]);
        expect(confirm).toHaveBeenCalledTimes(1);
        expect(confirm).toHaveBeenCalledWith("fs_move_file", 'move file "a.txt" to "b.txt"');
        expect(fs.readFile("a.txt")).toBe("alpha");
        expect(fs.readFile("b.txt")).toBeUndefined();

        confirm.mockResolvedValueOnce(true);
        const allowedNew = await client.callTool("fs_move_file", { source: "a.txt", destination: "b.txt" });
        expect(allowedNew).toEqual([{ type: "text", text: "Successfully moved a.txt to b.txt" }]);
        expect(confirm).toHaveBeenCalledTimes(2);
        expect(fs.readFile("a.txt")).toBeUndefined();
        expect(fs.readFile("b.txt")).toBe("alpha");

        const deniedOverwrite = await client.callTool("fs_move_file", {
            source: "b.txt",
            destination: "existing.txt",
        });
        expect(deniedOverwrite).toEqual([{ type: "text", text: "Access denied by user." }]);
        expect(confirm).toHaveBeenCalledTimes(3);
        expect(confirm).toHaveBeenLastCalledWith(
            "fs_move_file",
            'move file "b.txt" to "existing.txt" (overwriting existing file)',
        );
        expect(fs.readFile("b.txt")).toBe("alpha");
        expect(fs.readFile("existing.txt")).toBe("old");

        confirm.mockResolvedValueOnce(true);
        const allowedOverwrite = await client.callTool("fs_move_file", {
            source: "b.txt",
            destination: "existing.txt",
        });
        expect(allowedOverwrite).toEqual([{ type: "text", text: "Successfully moved b.txt to existing.txt" }]);
        expect(confirm).toHaveBeenCalledTimes(4);
        expect(fs.readFile("b.txt")).toBeUndefined();
        expect(fs.readFile("existing.txt")).toBe("alpha");
    });

    it("does not prompt for non-destructive read, list, mkdir, search, info, duplicate, or tree tools", async () => {
        const confirm = vi.fn(async () => false);
        const { client, fs } = await openClient(
            { "dir/doc.txt": "hello world", "dir/dup.txt": "hello world" },
            confirm,
        );

        await client.callTool("fs_read_file", { path: "dir/doc.txt" });
        await client.callTool("fs_list_directory", { path: "dir" });
        await client.callTool("fs_create_directory", { path: "newdir" });
        await client.callTool("fs_search_files", { pattern: "*.txt" });
        await client.callTool("fs_get_file_info", { path: "dir/doc.txt" });
        await client.callTool("fs_find_duplicates", { path: "dir", byContent: false });
        await client.callTool("fs_tree_view", { path: "" });

        expect(fs.hasDir("newdir")).toBe(true);
        expect(confirm).not.toHaveBeenCalled();
    });

    it("uses alertConfirm with language.mcpAccessPrompt by default and preserves replacement patterns in paths", async () => {
        const { client, fs } = await openClient({ "price$&.txt": "data" });
        alerts.confirm.mockResolvedValueOnce(false);

        const result = await client.callTool("fs_delete_file", { path: "price$&.txt" });
        expect(result).toEqual([{ type: "text", text: "Access denied by user." }]);
        expect(alerts.confirm).toHaveBeenCalledTimes(1);
        const expected = language.mcpAccessPrompt
            .replace("{{tool}}", () => "fs_delete_file")
            .replace("{{action}}", () => 'delete file "price$&.txt"');
        expect(alerts.confirm).toHaveBeenCalledWith(expected);
        expect(fs.readFile("price$&.txt")).toBe("data");
    });

    it("re-checks the directory handle after awaiting confirmation", async () => {
        let resolveConfirm!: (value: boolean) => void;
        const confirm = vi.fn(
            () =>
                new Promise<boolean>((resolve) => {
                    resolveConfirm = resolve;
                }),
        );
        const { client, fs } = await openClient({ "notes.txt": "keep" }, confirm);

        const pending = client.callTool("fs_delete_file", { path: "notes.txt" });
        await Promise.resolve();
        (client as unknown as { directoryHandle: FileSystemDirectoryHandle | null }).directoryHandle = null;
        resolveConfirm(true);

        const answer = await pending;
        expect(answer).toEqual([{ type: "text", text: "No directory selected. Use fs_select_directory first." }]);
        expect(fs.readFile("notes.txt")).toBe("keep");
    });

    it("surfaces non-NotFoundError failures during target existence checks instead of skipping confirmation", async () => {
        const confirm = vi.fn(async () => true);
        const { client, fs } = await openClient({ "folder/item.txt": "inside" }, confirm);

        const result = await client.callTool("fs_write_file", { path: "folder", content: "bad" });
        expect(result[0]).toMatchObject({ type: "text" });
        expect((result[0] as { text: string }).text).toContain("Error:");
        expect(confirm).not.toHaveBeenCalled();
        expect(fs.hasDir("folder")).toBe(true);
    });
});
