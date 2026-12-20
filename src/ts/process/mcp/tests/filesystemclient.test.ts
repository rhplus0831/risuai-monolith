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

vi.mock(
    "src/ts/process/dynamicutils/pdf.js",
    () =>
        ({
            convertPdfToImages: vi.fn(),
        }) satisfies typeof import("src/ts/process/dynamicutils/pdf.js"),
);

import { convertPdfToImages } from "src/ts/process/dynamicutils/pdf.js";
import * as compression from "src/ts/media/compressImage/lossyCompression";
import { FileSystemClient } from "../filesystemclient";

type FakeContent = string | File;
type FakeNode = { kind: "file"; content: FakeContent } | { kind: "dir"; children: Map<string, FakeNode> };

interface FakeFsOptions {
    caseInsensitive?: boolean;
    withIsSameEntry?: boolean;
    /** Replaces methods of every writable the files create. */
    writable?: Partial<Record<"write" | "close" | "abort", () => Promise<void>>>;
}

function makeNotFoundError(message: string) {
    return new DOMException(message, "NotFoundError");
}

function makeTypeMismatchError(message: string) {
    return new DOMException(message, "TypeMismatchError");
}

function findChildEntry(
    children: Map<string, FakeNode>,
    childName: string,
    caseInsensitive: boolean,
): [string, FakeNode] | undefined {
    const exact = children.get(childName);
    if (exact) {
        return [childName, exact];
    }
    if (!caseInsensitive) {
        return undefined;
    }
    const folded = childName.normalize("NFC").toLowerCase();
    for (const [key, value] of children.entries()) {
        if (key.normalize("NFC").toLowerCase() === folded) {
            return [key, value];
        }
    }
    return undefined;
}

const fakeHandleNodes = new WeakMap<FileSystemFileHandle, Extract<FakeNode, { kind: "file" }>>();

function createFakeFileHandle(
    name: string,
    node: Extract<FakeNode, { kind: "file" }>,
    options: FakeFsOptions = {},
): FileSystemFileHandle {
    const handle: Record<string, unknown> = {
        kind: "file",
        name,
        async getFile() {
            if (node.content instanceof File) return node.content;
            const bytes = new TextEncoder().encode(node.content);
            return new File([bytes], name, { type: "text/plain" });
        },
        async createWritable() {
            let next = "";
            return {
                async write(chunk: unknown) {
                    if (typeof chunk === "string") {
                        next += chunk;
                    } else if (chunk instanceof Blob) {
                        next += await chunk.text();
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
                ...options.writable,
            } as unknown as FileSystemWritableFileStream;
        },
    };
    if (options.withIsSameEntry) {
        handle.isSameEntry = async (other: FileSystemHandle) => {
            return fakeHandleNodes.get(other as FileSystemFileHandle) === node;
        };
    }
    const typed = handle as unknown as FileSystemFileHandle;
    fakeHandleNodes.set(typed, node);
    return typed;
}

function createFakeDirHandle(
    name: string,
    node: Extract<FakeNode, { kind: "dir" }>,
    options: FakeFsOptions = {},
): FileSystemDirectoryHandle {
    const caseInsensitive = options.caseInsensitive ?? false;
    return {
        kind: "directory",
        name,
        async getDirectoryHandle(childName: string, handleOptions?: { create?: boolean }) {
            const found = findChildEntry(node.children, childName, caseInsensitive);
            if (!found) {
                if (handleOptions?.create) {
                    const created: Extract<FakeNode, { kind: "dir" }> = { kind: "dir", children: new Map() };
                    node.children.set(childName, created);
                    return createFakeDirHandle(childName, created, options);
                }
                throw makeNotFoundError(`Directory not found: ${childName}`);
            }
            const [actualName, existing] = found;
            if (existing.kind !== "dir") {
                throw makeTypeMismatchError(`Not a directory: ${childName}`);
            }
            return createFakeDirHandle(actualName, existing, options);
        },
        async getFileHandle(childName: string, handleOptions?: { create?: boolean }) {
            const found = findChildEntry(node.children, childName, caseInsensitive);
            if (!found) {
                if (handleOptions?.create) {
                    const created: Extract<FakeNode, { kind: "file" }> = { kind: "file", content: "" };
                    node.children.set(childName, created);
                    return createFakeFileHandle(childName, created, options);
                }
                throw makeNotFoundError(`File not found: ${childName}`);
            }
            const [actualName, existing] = found;
            if (existing.kind !== "file") {
                throw makeTypeMismatchError(`Not a file: ${childName}`);
            }
            return createFakeFileHandle(actualName, existing, options);
        },
        async removeEntry(childName: string) {
            const found = findChildEntry(node.children, childName, caseInsensitive);
            if (!found) {
                throw makeNotFoundError(`Entry not found: ${childName}`);
            }
            node.children.delete(found[0]);
        },
        async *entries() {
            for (const [childName, child] of node.children.entries()) {
                yield [
                    childName,
                    child.kind === "dir"
                        ? createFakeDirHandle(childName, child, options)
                        : createFakeFileHandle(childName, child, options),
                ] as [string, FileSystemHandle];
            }
        },
    } as unknown as FileSystemDirectoryHandle;
}

function createFakeFs(initial: Record<string, FakeContent> = {}, options: FakeFsOptions = {}) {
    const root: Extract<FakeNode, { kind: "dir" }> = { kind: "dir", children: new Map() };
    const setFile = (path: string, content: FakeContent) => {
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
    const linkFile = (existingPath: string, aliasPath: string) => {
        const existingParts = existingPath.split("/").filter(Boolean);
        let cur: FakeNode = root;
        for (const part of existingParts) {
            if (cur.kind !== "dir") throw new Error("Not a directory");
            const next = cur.children.get(part);
            if (!next) throw new Error(`Missing source: ${existingPath}`);
            cur = next;
        }
        if (cur.kind !== "file") throw new Error("Not a file");
        const aliasParts = aliasPath.split("/").filter(Boolean);
        const aliasName = aliasParts.pop()!;
        let dir = root;
        for (const part of aliasParts) {
            let next = dir.children.get(part);
            if (!next) {
                next = { kind: "dir", children: new Map() };
                dir.children.set(part, next);
            }
            dir = next as Extract<FakeNode, { kind: "dir" }>;
        }
        dir.children.set(aliasName, cur);
    };
    const readFile = (path: string): FakeContent | undefined => {
        const parts = path.split("/").filter(Boolean);
        let cur: FakeNode = root;
        for (const part of parts) {
            if (cur.kind !== "dir") return undefined;
            const found = findChildEntry(cur.children, part, options.caseInsensitive ?? false);
            if (!found) return undefined;
            cur = found[1];
        }
        return cur.kind === "file" ? cur.content : undefined;
    };
    const hasDir = (path: string): boolean => {
        const parts = path.split("/").filter(Boolean);
        let cur: FakeNode = root;
        for (const part of parts) {
            if (cur.kind !== "dir") return false;
            const found = findChildEntry(cur.children, part, options.caseInsensitive ?? false);
            if (!found) return false;
            cur = found[1];
        }
        return cur.kind === "dir";
    };
    for (const [path, content] of Object.entries(initial)) {
        setFile(path, content);
    }
    const handle = createFakeDirHandle("root", root, options);
    return { handle, readFile, hasDir, setFile, linkFile };
}

async function openClient(
    initial: Record<string, FakeContent>,
    confirm?: (tool: string, action: string) => Promise<boolean>,
    options: FakeFsOptions = {},
) {
    const fs = createFakeFs(initial, options);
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
    vi.restoreAllMocks();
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

describe("filesystem text reads", () => {
    it("returns complete multibyte text without a truncation notice", async () => {
        const text = "서울 🌙";
        const { client } = await openClient({ "notes.txt": text });
        expect(await client.callTool("fs_read_file", { path: "notes.txt" })).toEqual([{ type: "text", text }]);
    });

    it("reports the byte length of a truncated multibyte text file", async () => {
        const prefix = "é".repeat(50_000);
        const { client } = await openClient({ "notes.txt": prefix + "é" });
        const [reply] = await client.callTool("fs_read_file", { path: "notes.txt" });
        if (reply.type !== "text") throw new Error("Expected a text reply");
        expect(reply.text.split("\n")[0]).toBe("Content truncated (showing 100000 of 100002 remaining bytes)");
        expect(reply.text.endsWith(prefix)).toBe(true);
    });
});

describe("filesystem image reads", () => {
    it.each([
        ["book.PDF", ""],
        ["book", "application/pdf"],
    ])("returns %s pages as raw base64 in page order with the canvas output MIME type", async (name, type) => {
        vi.mocked(convertPdfToImages).mockResolvedValueOnce([
            "data:image/jpeg;base64,/9j/2Q==",
            "data:image/png;base64,iVBORw==",
        ]);
        const { client } = await openClient({ [name]: new File(["pdf"], name, { type }) });
        expect(await client.callTool("fs_read_file", { path: name })).toEqual([
            { type: "image", mimeType: "image/jpeg", data: "/9j/2Q==" },
            { type: "image", mimeType: "image/png", data: "iVBORw==" },
        ]);
    });

    it("answers with text when a PDF canvas yielded no image", async () => {
        vi.mocked(convertPdfToImages).mockResolvedValueOnce(["data:,"]);
        const { client } = await openClient({ "book.pdf": new File(["pdf"], "book.pdf") });
        expect(await client.callTool("fs_read_file", { path: "book.pdf" })).toEqual([
            { type: "text", text: expect.stringContaining("PDF") },
        ]);
    });

    it.each([
        ["icon.SVG", ""],
        ["icon", "image/svg+xml"],
    ])("reads SVG source as text for %s with MIME %s", async (name, type) => {
        const text = '<svg xmlns="http://www.w3.org/2000/svg"></svg>';
        const { client } = await openClient({ [name]: new File([text], name, { type }) });
        expect(await client.callTool("fs_read_file", { path: name })).toEqual([{ type: "text", text }]);
    });

    it.each<[string, string, number[], string]>([
        ["photo.jpeg", "", [0xff, 0xd8, 0xff, 0xd9], "image/jpeg"],
        ["photo.webp", "image/png", [82, 73, 70, 70, 0, 0, 0, 0, 87, 69, 66, 80], "image/webp"],
    ])("uses the file signature for %s even with missing or inaccurate MIME", async (name, type, bytes, mimeType) => {
        const image = new File([new Uint8Array(bytes)], name, { type });
        const { client } = await openClient({ [name]: image });
        expect(await client.callTool("fs_read_file", { path: name })).toEqual([
            { type: "image", mimeType, data: Buffer.from(bytes).toString("base64") },
        ]);
    });

    it.each<[string, string, number[]]>([
        ["photo.bmp", "image/bmp", [0x42, 0x4d, 0, 0]],
        ["icon.ico", "", [0, 0, 1, 0]],
    ])("uses the encoded bytes and MIME when the browser converts %s", async (name, type, header) => {
        const bytes = new Uint8Array(header);
        const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
        const encode = vi.spyOn(compression, "doLossyCompression").mockResolvedValueOnce(jpeg);
        const { client } = await openClient({ [name]: new File([bytes], name, { type }) });
        expect(await client.callTool("fs_read_file", { path: name })).toEqual([
            { type: "image", mimeType: "image/jpeg", data: jpeg.toString("base64") },
        ]);
        expect(encode).toHaveBeenCalledExactlyOnceWith(bytes);
    });

    it("returns the PNG fallback for a converted bitmap", async () => {
        const png = Buffer.from("89504e470d0a1a0a", "hex");
        vi.spyOn(compression, "doLossyCompression").mockResolvedValueOnce(png);
        const { client } = await openClient({ "icon.bmp": new File(["BM"], "icon.bmp") });
        expect(await client.callTool("fs_read_file", { path: "icon.bmp" })).toEqual([
            { type: "image", mimeType: "image/png", data: png.toString("base64") },
        ]);
    });

    it.each([
        ["photo.HEIC", ""],
        ["photo", "image/heic"],
    ])("reports an unreadable %s as a text error", async (name, type) => {
        vi.spyOn(compression, "doLossyCompression").mockRejectedValueOnce(new Error("Unable to decode image"));
        const { client } = await openClient({ [name]: new File(["data"], name, { type }) });
        expect(await client.callTool("fs_read_file", { path: name })).toEqual([
            { type: "text", text: expect.stringContaining("Unable to decode image") },
        ]);
    });

    it("reports the size limit instead of returning an incomplete image", async () => {
        const image = new File([new Uint8Array(5 * 1024 * 1024 + 1)], "large.png", { type: "image/png" });
        const { client } = await openClient({ [image.name]: image });
        const [answer] = await client.callTool("fs_read_file", { path: image.name });
        expect(answer.type).toBe("text");
        if (answer.type === "text") expect(answer.text).toContain("5 MiB");
    });

    it("reports a converted bitmap over 5 MiB as text even when the original is small", async () => {
        const png = Buffer.alloc(5 * 1024 * 1024 + 1);
        png.set(Buffer.from("89504e470d0a1a0a", "hex"));
        vi.spyOn(compression, "doLossyCompression").mockResolvedValueOnce(png);
        const { client } = await openClient({ "icon.bmp": new File(["BM"], "icon.bmp") });
        const [answer] = await client.callTool("fs_read_file", { path: "icon.bmp" });
        expect(answer.type).toBe("text");
        if (answer.type === "text") expect(answer.text).toContain("Converted image exceeds the 5 MiB limit");
    });

    it("returns a 128 KiB image as raw base64 with its original MIME type", async () => {
        const bytes = new Uint8Array(128 * 1024).fill(0xff);
        bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
        const image = new File([bytes], "photo.png", { type: "image/png" });
        const { client } = await openClient({ [image.name]: image });

        const [answer] = await client.callTool("fs_read_file", { path: image.name });

        if (answer.type === "text") throw new Error(answer.text);
        expect(answer).toEqual({
            type: "image",
            mimeType: "image/png",
            data: btoa("\x89PNG\r\n\x1a\n" + "\xff".repeat(bytes.length - 8)),
        });
    });
});

describe("filesystem search paths", () => {
    it.each([
        ["lit*[+].TXT", false, ["Lit[+].txt", "Lit-more[+].txt", "Lit1[+].txt"]],
        ["lit*[+].TXT", true, []],
        ["Lit?[+].txt", true, ["Lit1[+].txt"]],
        ["Lit[+].txt", true, ["Lit[+].txt"]],
        ["?.txt", true, []],
        ["??.txt", true, ["📎.txt"]],
    ] as const)("matches filename glob %j with caseSensitive=%s", async (pattern, caseSensitive, expected) => {
        const { client } = await openClient({
            "Lit[+].txt": "",
            "Lit-more[+].txt": "",
            "Lit1[+].txt": "",
            "LitZZ.txt": "",
            "📎.txt": "",
        });
        expect(await client.callTool("fs_search_files", { pattern, caseSensitive })).toEqual([
            {
                type: "text",
                text: expected.length
                    ? `Found ${expected.length} matches:\n${expected.join("\n")}`
                    : "No matches found",
            },
        ]);
    });

    it.each([
        ["adjacent stars", "*".repeat(2048) + "x"],
        ["stars separated by literals", "*a".repeat(64) + "*b"],
    ])("rejects a long filename with a missing suffix in a glob with %s", async (_label, pattern) => {
        const { client } = await openClient({ ["a".repeat(240) + ".txt"]: "" });
        expect(await client.callTool("fs_search_files", { pattern })).toEqual([
            { type: "text", text: "No matches found" },
        ]);
    });

    it("finds text across split UTF-8 sequences", async () => {
        const size = 64 * 1024;
        const file = new File(["a".repeat(size - 2), "Zé가A", "b".repeat(3 * size)], "book.txt");
        const { client } = await openClient({ "sub/book.txt": file, "sub/note.md": "other" });
        const search = (content: string, caseSensitive = false) =>
            client.callTool("fs_search_files", { content, caseSensitive, pattern: "*.md" });
        expect(await search("zÉ가a")).toEqual([{ type: "text", text: "Found 2 matches:\nsub/book.txt\nsub/note.md" }]);
        expect(await search("zÉ가a", true)).toEqual([{ type: "text", text: "Found 1 matches:\nsub/note.md" }]);
        expect(await search("bbbb")).toEqual([{ type: "text", text: "Found 2 matches:\nsub/book.txt\nsub/note.md" }]);
    });

    it("keeps contextual Greek lowercase across a slice boundary", async () => {
        const { client } = await openClient({ "text.txt": "a".repeat(64 * 1024 - 4) + "ΟΣΑ" });
        expect(await client.callTool("fs_search_files", { content: "οσα" })).toEqual([
            { type: "text", text: "Found 1 matches:\ntext.txt" },
        ]);
    });

    it("hashes files in the requested directory even when the picked root has a different duplicate pair", async () => {
        const { client } = await openClient({
            "a.txt": "root",
            "b.txt": "root",
            "docs/a.txt": "unique",
            "docs/b.txt": "copy",
            "docs/archive/c.txt": "copy",
        });

        const answer = await client.callTool("fs_find_duplicates", { path: "./docs//", byContent: true });

        expect(answer).toEqual([
            { type: "text", text: "Duplicate content (2 files):\n  docs/b.txt\n  docs/archive/c.txt\n" },
        ]);
    });

    it("reports duplicate names relative to the picked root", async () => {
        const { client } = await openClient({
            "a.txt": "root",
            "docs/a.txt": "draft",
            "docs/archive/a.txt": "original",
        });

        const answer = await client.callTool("fs_find_duplicates", { path: "docs" });

        expect(answer).toEqual([
            { type: "text", text: 'Duplicate name "a.txt" (2 files):\n  docs/a.txt\n  docs/archive/a.txt\n' },
        ]);
    });

    it("returns a search path that reads the matching file even when its name exists at the root", async () => {
        const { client } = await openClient({
            "a.txt": "root",
            "docs/archive/a.txt": "original",
        });

        const [answer] = await client.callTool("fs_search_files", { path: "./docs//archive/", pattern: "*.txt" });

        expect(answer).toEqual({ type: "text", text: "Found 1 matches:\ndocs/archive/a.txt" });
        if (answer.type !== "text") throw new Error("Expected search results");
        const path = answer.text.split("\n")[1];
        expect(await client.callTool("fs_read_file", { path })).toEqual([{ type: "text", text: "original" }]);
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

describe("filesystem write failures", () => {
    it.each([
        { tool: "fs_write_file", stage: "write", args: { path: "new.txt", content: "data" } },
        { tool: "fs_write_file", stage: "close", args: { path: "new.txt", content: "data" } },
        { tool: "fs_copy_file", stage: "write", args: { source: "src.txt", destination: "new.txt" } },
        { tool: "fs_copy_file", stage: "close", args: { source: "src.txt", destination: "new.txt" } },
    ])("$tool aborts the writable and reports the original error when $stage fails", async ({ tool, stage, args }) => {
        const abort = vi.fn(async () => {
            throw new Error("Abort failed too");
        });
        const fail = async () => {
            throw new Error("Disk full");
        };
        const { client } = await openClient({ "src.txt": "source" }, undefined, {
            writable: { [stage]: fail, abort },
        });
        expect(await client.callTool(tool, args)).toEqual([{ type: "text", text: "Error: Disk full" }]);
        expect(abort).toHaveBeenCalledOnce();
    });
});

describe("filesystem same-entry move and copy guards", () => {
    it("refuses identical and dot/extra-slash moves before confirmation without deleting the file", async () => {
        const confirm = vi.fn(async () => true);
        const { client, fs } = await openClient({ "dir/note.txt": "precious" }, confirm);

        const same = await client.callTool("fs_move_file", {
            source: "dir/note.txt",
            destination: "dir/note.txt",
        });
        expect((same[0] as { text: string }).text.toLowerCase()).toContain("same file");
        expect(confirm).not.toHaveBeenCalled();
        expect(fs.readFile("dir/note.txt")).toBe("precious");

        const normalizedSame = await client.callTool("fs_move_file", {
            source: "./dir//note.txt",
            destination: "dir/./note.txt/",
        });
        expect((normalizedSame[0] as { text: string }).text.toLowerCase()).toContain("same file");
        expect(confirm).not.toHaveBeenCalled();
        expect(fs.readFile("dir/note.txt")).toBe("precious");
    });

    it("refuses identical and normalized same-entry copies before confirmation", async () => {
        const confirm = vi.fn(async () => true);
        const { client, fs } = await openClient({ "src.txt": "keep" }, confirm);

        const res = await client.callTool("fs_copy_file", { source: "src.txt", destination: "./src.txt" });
        expect((res[0] as { text: string }).text.toLowerCase()).toContain("same file");
        expect(confirm).not.toHaveBeenCalled();
        expect(fs.readFile("src.txt")).toBe("keep");
    });

    it.each([
        { withIsSameEntry: true, label: "with isSameEntry" },
        { withIsSameEntry: false, label: "without isSameEntry" },
    ])(
        "refuses case-only moves and copies on case-insensitive volumes $label without prompting",
        async ({ withIsSameEntry }) => {
            const confirm = vi.fn(async () => true);
            const { client, fs } = await openClient({ "Sub/Foo.txt": "case-data" }, confirm, {
                caseInsensitive: true,
                withIsSameEntry,
            });

            const moveRes = await client.callTool("fs_move_file", {
                source: "Sub/Foo.txt",
                destination: "sub/foo.txt",
            });
            expect((moveRes[0] as { text: string }).text.toLowerCase()).toContain("same file");
            expect(confirm).not.toHaveBeenCalled();
            expect(fs.readFile("Sub/Foo.txt")).toBe("case-data");

            const copyRes = await client.callTool("fs_copy_file", {
                source: "Sub/Foo.txt",
                destination: "sub/foo.txt",
            });
            expect((copyRes[0] as { text: string }).text.toLowerCase()).toContain("same file");
            expect(confirm).not.toHaveBeenCalled();
            expect(fs.readFile("Sub/Foo.txt")).toBe("case-data");
        },
    );

    it("allows case-only rename and distinct-case overwrite on case-sensitive volumes", async () => {
        const confirm = vi.fn(async () => true);
        const { client, fs } = await openClient({ "Foo.txt": "upper" }, confirm, {
            caseInsensitive: false,
            withIsSameEntry: false,
        });

        const renameRes = await client.callTool("fs_move_file", { source: "Foo.txt", destination: "foo.txt" });
        expect(renameRes).toEqual([{ type: "text", text: "Successfully moved Foo.txt to foo.txt" }]);
        expect(confirm).toHaveBeenCalledTimes(1);
        expect(fs.readFile("Foo.txt")).toBeUndefined();
        expect(fs.readFile("foo.txt")).toBe("upper");

        fs.setFile("Foo.txt", "new-upper");
        const overwriteRes = await client.callTool("fs_move_file", { source: "Foo.txt", destination: "foo.txt" });
        expect(overwriteRes).toEqual([{ type: "text", text: "Successfully moved Foo.txt to foo.txt" }]);
        expect(confirm).toHaveBeenCalledTimes(2);
        expect(confirm).toHaveBeenLastCalledWith(
            "fs_move_file",
            'move file "Foo.txt" to "foo.txt" (overwriting existing file)',
        );
        expect(fs.readFile("Foo.txt")).toBeUndefined();
        expect(fs.readFile("foo.txt")).toBe("new-upper");
    });

    it("re-verifies same-entry after confirmation before mutating disk in move and copy", async () => {
        let resolveMoveConfirm!: (value: boolean) => void;
        let markMoveConfirmEntered!: () => void;
        const moveConfirmEntered = new Promise<void>((resolve) => {
            markMoveConfirmEntered = resolve;
        });
        const moveConfirm = vi.fn(() => {
            markMoveConfirmEntered();
            return new Promise<boolean>((resolve) => {
                resolveMoveConfirm = resolve;
            });
        });
        const moveCtx = await openClient({ "alpha.txt": "keep-alpha" }, moveConfirm, { withIsSameEntry: true });
        const pendingMove = moveCtx.client.callTool("fs_move_file", {
            source: "alpha.txt",
            destination: "alias.txt",
        });
        await moveConfirmEntered;
        moveCtx.fs.linkFile("alpha.txt", "alias.txt");
        resolveMoveConfirm(true);
        const moveAnswer = await pendingMove;
        expect((moveAnswer[0] as { text: string }).text.toLowerCase()).toContain("same file");
        expect(moveCtx.fs.readFile("alpha.txt")).toBe("keep-alpha");

        let resolveCopyConfirm!: (value: boolean) => void;
        let markCopyConfirmEntered!: () => void;
        const copyConfirmEntered = new Promise<void>((resolve) => {
            markCopyConfirmEntered = resolve;
        });
        const copyConfirm = vi.fn(() => {
            markCopyConfirmEntered();
            return new Promise<boolean>((resolve) => {
                resolveCopyConfirm = resolve;
            });
        });
        const copyCtx = await openClient({ "src.txt": "keep-src", "dst.txt": "old-dst" }, copyConfirm, {
            withIsSameEntry: true,
        });
        const pendingCopy = copyCtx.client.callTool("fs_copy_file", {
            source: "src.txt",
            destination: "dst.txt",
        });
        await copyConfirmEntered;
        copyCtx.fs.linkFile("src.txt", "dst.txt");
        resolveCopyConfirm(true);
        const copyAnswer = await pendingCopy;
        expect((copyAnswer[0] as { text: string }).text.toLowerCase()).toContain("same file");
        expect(copyCtx.fs.readFile("src.txt")).toBe("keep-src");
    });
});
