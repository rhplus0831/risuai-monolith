import { language } from "src/lang";
import { alertConfirm } from "../../alert";
import { debugLog } from "../../diagnostics/debugLog";
import { doLossyCompression } from "../../media/compressImage/lossyCompression";
import { getImageType } from "../../media/imageType";
import { MCPClientLike } from "./internalmcp";
import type { MCPTool, RPCToolCallContent } from "./mcplib";

/** Keep case comparisons and question marks on the same UTF-16 units as the filename. */
function foldGlobCase(value: string): string {
    return value.replace(/[a-z\u0080-\uffff]/g, (unit) => {
        const upper = unit.toUpperCase();
        // Match the legacy case-insensitive comparison without expanding a unit or folding non-ASCII into ASCII.
        return upper.length === 1 && (unit.charCodeAt(0) < 128 || upper.charCodeAt(0) >= 128) ? upper : unit;
    });
}

function createGlobMatcher(pattern: string, caseSensitive: boolean): (name: string) => boolean {
    const collapsed = pattern.replace(/\*+/g, "*");
    const glob = caseSensitive ? collapsed : foldGlobCase(collapsed);
    return (name) => {
        const filename = caseSensitive ? name : foldGlobCase(name);
        let nameIndex = 0;
        let patternIndex = 0;
        let star = -1;
        let starEnd = 0;

        while (nameIndex < filename.length) {
            const token = glob[patternIndex];
            if (token === "*") {
                star = patternIndex++;
                starEnd = nameIndex;
            } else if (token === "?" || token === filename[nameIndex]) {
                patternIndex++;
                nameIndex++;
            } else if (star !== -1) {
                // Only the latest star needs to grow. Each retry consumes one more filename unit.
                patternIndex = star + 1;
                nameIndex = ++starEnd;
            } else {
                return false;
            }
        }
        if (glob[patternIndex] === "*") patternIndex++;
        return patternIndex === glob.length;
    };
}

/**
 * `internal:fs` is one tab instance shared with server jobs through `readyTabClient` in
 * `src/ts/process/mcp/mcp.ts`. Its first handshake opens the directory picker; a server job reaches
 * it through `src/ts/network/jobChannel.ts`. PDF reads render page images through
 * `src/ts/process/dynamicutils/pdf.ts`. Only implemented tools are advertised.
 */
export class FileSystemClient extends MCPClientLike {
    private directoryHandle: FileSystemDirectoryHandle | null = null;
    private initialized: boolean = false;
    private readonly confirmAccess: (tool: string, action: string) => Promise<boolean>;

    constructor(options: { confirm?: (tool: string, action: string) => Promise<boolean> } = {}) {
        super("internal:fs");
        this.serverInfo.serverInfo.name = "File System Access MCP";
        this.serverInfo.serverInfo.version = "1.0.0";
        this.serverInfo.instructions = "FProvides file system access using the File System Access API";
        this.confirmAccess =
            options.confirm ??
            ((tool, action) =>
                alertConfirm(
                    language.mcpAccessPrompt.replace("{{tool}}", () => tool).replace("{{action}}", () => action),
                ));
    }

    async checkHandshake() {
        if (!this.initialized) {
            await this.initializeDirectory();
            this.initialized = true;
        }
        return this.serverInfo;
    }

    private async initializeDirectory(): Promise<void> {
        if (!("showDirectoryPicker" in window)) {
            throw new Error(
                "File System Access API is not supported in this browser. Please use a compatible browser like Chrome or Edge.",
            );
        }

        try {
            this.directoryHandle = await (window as any).showDirectoryPicker();
            if (!this.directoryHandle) {
                throw new Error("Directory selection was cancelled or failed.");
            }
            debugLog(`FileSystemClient: Selected directory: ${this.directoryHandle.name}`);
        } catch (error) {
            throw new Error("Directory selection cancelled or failed. Please try again.");
        }
    }

    async getToolList(): Promise<MCPTool[]> {
        return [
            {
                name: "fs_read_file",
                description: "Read text files, PDFs and images. SVG files return source text.",
                inputSchema: {
                    type: "object",
                    properties: {
                        path: {
                            type: "string",
                            description: "Path to the file relative to selected directory",
                        },
                    },
                    required: ["path"],
                },
            },
            {
                name: "fs_write_file",
                description: "Write contents to a file",
                inputSchema: {
                    type: "object",
                    properties: {
                        path: {
                            type: "string",
                            description: "Path to the file relative to selected directory",
                        },
                        content: {
                            type: "string",
                            description: "Content to write to the file",
                        },
                    },
                    required: ["path", "content"],
                },
            },
            {
                name: "fs_list_directory",
                description: "List contents of a directory",
                inputSchema: {
                    type: "object",
                    properties: {
                        path: {
                            type: "string",
                            description: "Path to the directory relative to selected directory (empty for root)",
                        },
                    },
                    required: [],
                },
            },
            {
                name: "fs_create_directory",
                description: "Create a new directory",
                inputSchema: {
                    type: "object",
                    properties: {
                        path: {
                            type: "string",
                            description: "Path to the directory to create relative to selected directory",
                        },
                    },
                    required: ["path"],
                },
            },
            {
                name: "fs_delete_file",
                description: "Delete a file",
                inputSchema: {
                    type: "object",
                    properties: {
                        path: {
                            type: "string",
                            description: "Path to the file to delete relative to selected directory",
                        },
                    },
                    required: ["path"],
                },
            },
            {
                name: "fs_search_files",
                description: "Search for files by name pattern or content",
                inputSchema: {
                    type: "object",
                    properties: {
                        pattern: {
                            type: "string",
                            description: "Search pattern (supports glob patterns like *.js, test*)",
                        },
                        content: {
                            type: "string",
                            description: "Search for files containing this text",
                        },
                        path: {
                            type: "string",
                            description: "Directory to search in (default: root)",
                        },
                        maxDepth: {
                            type: "number",
                            description: "Maximum depth to search (default: 10)",
                        },
                        caseSensitive: {
                            type: "boolean",
                            description: "Case sensitive search (default: false)",
                        },
                    },
                    required: [],
                },
            },
            {
                name: "fs_copy_file",
                description: "Copy a file to another location",
                inputSchema: {
                    type: "object",
                    properties: {
                        source: {
                            type: "string",
                            description: "Source file path",
                        },
                        destination: {
                            type: "string",
                            description: "Destination file path",
                        },
                    },
                    required: ["source", "destination"],
                },
            },
            {
                name: "fs_move_file",
                description: "Move/rename a file",
                inputSchema: {
                    type: "object",
                    properties: {
                        source: {
                            type: "string",
                            description: "Source file path",
                        },
                        destination: {
                            type: "string",
                            description: "Destination file path",
                        },
                    },
                    required: ["source", "destination"],
                },
            },
            {
                name: "fs_get_file_info",
                description: "Get detailed information about a file",
                inputSchema: {
                    type: "object",
                    properties: {
                        path: {
                            type: "string",
                            description: "Path to the file",
                        },
                    },
                    required: ["path"],
                },
            },
            {
                name: "fs_find_duplicates",
                description: "Find duplicate files by content or name",
                inputSchema: {
                    type: "object",
                    properties: {
                        path: {
                            type: "string",
                            description: "Directory to search in (default: root)",
                        },
                        byContent: {
                            type: "boolean",
                            description: "Compare by content hash (default: false, compares by name)",
                        },
                    },
                    required: [],
                },
            },
            {
                name: "fs_tree_view",
                description: "Get a tree view of the directory structure",
                inputSchema: {
                    type: "object",
                    properties: {
                        path: {
                            type: "string",
                            description: "Root path for tree view (default: root)",
                        },
                        maxDepth: {
                            type: "number",
                            description: "Maximum depth to display (default: 5)",
                        },
                        showHidden: {
                            type: "boolean",
                            description: "Show hidden files (default: false)",
                        },
                    },
                    required: [],
                },
            },
        ];
    }

    async callTool(toolName: string, args: any): Promise<RPCToolCallContent[]> {
        try {
            switch (toolName) {
                case "fs_read_file":
                    return await this.readFile(args.path);
                case "fs_write_file":
                    return await this.writeFile(args.path, args.content);
                case "fs_list_directory":
                    return await this.listDirectory(args.path || "");
                case "fs_create_directory":
                    return await this.createDirectory(args.path);
                case "fs_delete_file":
                    return await this.deleteFile(args.path);
                case "fs_search_files":
                    return await this.searchFiles(args);
                case "fs_copy_file":
                    return await this.copyFile(args.source, args.destination);
                case "fs_move_file":
                    return await this.moveFile(args.source, args.destination);
                case "fs_get_file_info":
                    return await this.getFileInfo(args.path);
                case "fs_find_duplicates":
                    return await this.findDuplicates(args.path || "", args.byContent || false);
                case "fs_tree_view":
                    return await this.getTreeView(args.path || "", args.maxDepth || 5, args.showHidden || false);
                default:
                    return [
                        {
                            type: "text",
                            text: `Unknown tool: ${toolName}`,
                        },
                    ];
            }
        } catch (error) {
            return [
                {
                    type: "text",
                    text: `Error: ${error.message}`,
                },
            ];
        }
    }

    private async readFile(path: string): Promise<RPCToolCallContent[]> {
        if (!this.directoryHandle) {
            return [
                {
                    type: "text",
                    text: "No directory available. Directory selection may have been cancelled or failed.",
                },
            ];
        }

        const fileHandle = await this.getFileHandle(path);
        const file = await fileHandle.getFile();

        // Check file size
        if (file.size === 0) {
            return [
                {
                    type: "text",
                    text: "File is empty",
                },
            ];
        }

        const mime = file.type.toLowerCase().split(";", 1)[0].trim();
        const name = file.name.toLowerCase();
        if (name.endsWith(".pdf") || mime === "application/pdf") {
            return await this.readFileAsPDF(file);
        }

        // SVG source is useful as text. Image blocks require a supported raster format.
        const svg = name.endsWith(".svg") || mime === "image/svg+xml";
        if (
            !svg &&
            (mime.startsWith("image/") || /\.(?:jpe?g|png|gif|webp|bmp|ico|heic|heif|avif|tiff?)$/.test(name))
        ) {
            return await this.readImage(file);
        }
        return await this.readFileAsText(file, 0, 100000);
    }

    private async readFileAsPDF(file: File): Promise<RPCToolCallContent[]> {
        const { convertPdfToImages } = await import("src/ts/process/dynamicutils/pdf.js");
        const pdfBuffer = await file.arrayBuffer();
        const images = await convertPdfToImages(pdfBuffer, { scale: 1.5, format: "jpeg", quality: 0.8 });
        if (images.length === 0) {
            return [
                {
                    type: "text",
                    text: "No images extracted from PDF",
                },
            ];
        }
        return images.map((image) => {
            // Canvas can fall back to PNG even when the requested format is JPEG.
            const prefix = /^data:(image\/(?:jpeg|png));base64,/.exec(image);
            if (!prefix || prefix[0].length === image.length) throw new Error("Unable to render PDF page");
            return { type: "image", data: image.slice(prefix[0].length), mimeType: prefix[1] };
        });
    }

    private async readImage(file: File): Promise<RPCToolCallContent[]> {
        // A byte prefix of a large file would be an incomplete image.
        const limit = 5 * 1024 * 1024;
        if (file.size > limit) throw new Error("Image exceeds the 5 MiB limit");
        const bytes = new Uint8Array(await file.arrayBuffer());
        const format = getImageType(bytes);
        if (format === "JPEG" || format === "PNG" || format === "GIF" || format === "WEBP") {
            return [
                {
                    type: "image",
                    data: Buffer.from(bytes.buffer).toString("base64"),
                    mimeType: `image/${format.toLowerCase()}`,
                },
            ];
        }

        // A failed browser decode becomes a text answer through callTool.
        const converted = await doLossyCompression(bytes);
        if (converted.byteLength > limit) throw new Error("Converted image exceeds the 5 MiB limit");
        const output = getImageType(converted);
        if (output !== "WEBP" && output !== "JPEG" && output !== "PNG") throw new Error("Unable to convert image");
        return [{ type: "image", data: converted.toString("base64"), mimeType: `image/${output.toLowerCase()}` }];
    }

    private async readFileAsText(file: File, offset: number, limit: number): Promise<RPCToolCallContent[]> {
        const chunk = offset === 0 && file.size <= limit ? file : file.slice(offset, offset + limit);
        const content = await chunk.text();
        const wasTruncated = offset + chunk.size < file.size;
        const info: string[] = [];

        if (offset > 0) {
            info.push(`Reading from byte ${offset}`);
        }

        if (wasTruncated) {
            info.push(`Content truncated (showing ${chunk.size} of ${file.size - offset} remaining bytes)`);
        }

        const result = info.length > 0 ? `${info.join(", ")}\n\n${content}` : content;

        return [
            {
                type: "text",
                text: result,
            },
        ];
    }

    private accessDenied(): RPCToolCallContent[] {
        return [
            {
                type: "text",
                text: "Access denied by user.",
            },
        ];
    }

    private parsePathParts(path: string): string[] {
        return path.split("/").filter((part) => part.length > 0 && part !== ".");
    }

    private async getExistingFileHandle(path: string): Promise<FileSystemFileHandle | null> {
        if (this.parsePathParts(path).length === 0) {
            return null;
        }
        try {
            return await this.getFileHandle(path, false);
        } catch (error) {
            if ((error as { name?: unknown } | null)?.name === "NotFoundError") {
                return null;
            }
            throw error;
        }
    }

    private async resolveDiskSegments(parts: string[]): Promise<string[] | null> {
        if (!this.directoryHandle || parts.length === 0) {
            return null;
        }
        let currentDir: FileSystemDirectoryHandle = this.directoryHandle;
        const resolved: string[] = [];
        const fold = (segment: string) => segment.normalize("NFC").toLowerCase();

        for (let i = 0; i < parts.length; i++) {
            const target = parts[i];
            const targetFold = fold(target);
            const expectedKind = i === parts.length - 1 ? "file" : "directory";
            let exactMatch: [string, FileSystemHandle] | null = null;
            let foldedMatch: [string, FileSystemHandle] | null = null;

            for await (const [name, handle] of currentDir.entries()) {
                if (handle.kind !== expectedKind) {
                    continue;
                }
                if (name === target) {
                    exactMatch = [name, handle];
                    break;
                }
                if (!foldedMatch && fold(name) === targetFold) {
                    foldedMatch = [name, handle];
                }
            }

            const matched = exactMatch ?? foldedMatch;
            if (!matched) {
                return null;
            }
            resolved.push(matched[0]);
            if (i < parts.length - 1) {
                currentDir = matched[1] as FileSystemDirectoryHandle;
            }
        }
        return resolved;
    }

    private async isSameFileEntry(
        source: string,
        destination: string,
        sourceHandle: FileSystemFileHandle | null,
        destHandle: FileSystemFileHandle | null,
    ): Promise<boolean> {
        const sourceParts = this.parsePathParts(source);
        const destParts = this.parsePathParts(destination);
        if (
            sourceParts.length > 0 &&
            sourceParts.length === destParts.length &&
            sourceParts.every((part, i) => part === destParts[i])
        ) {
            return true;
        }

        if (sourceHandle && destHandle && typeof sourceHandle.isSameEntry === "function") {
            return await sourceHandle.isSameEntry(destHandle);
        }

        if (!sourceHandle || !destHandle || sourceParts.length === 0 || sourceParts.length !== destParts.length) {
            return false;
        }

        const fold = (segment: string) => segment.normalize("NFC").toLowerCase();
        if (!sourceParts.every((part, i) => fold(part) === fold(destParts[i]))) {
            return false;
        }

        const sourceDiskParts = await this.resolveDiskSegments(sourceParts);
        const destDiskParts = await this.resolveDiskSegments(destParts);
        if (!sourceDiskParts || !destDiskParts || sourceDiskParts.length !== destDiskParts.length) {
            return false;
        }
        return sourceDiskParts.every((part, i) => part === destDiskParts[i]);
    }

    private sameEntryRefusal(source: string, destination: string): RPCToolCallContent[] {
        return [
            {
                type: "text",
                text: `Error: Source and destination refer to the same file ("${source}" and "${destination}").`,
            },
        ];
    }

    private async fileExists(path: string): Promise<boolean> {
        return (await this.getExistingFileHandle(path)) !== null;
    }

    private async writeFile(path: string, content: string): Promise<RPCToolCallContent[]> {
        if (!this.directoryHandle) {
            return [
                {
                    type: "text",
                    text: "No directory selected. Use fs_select_directory first.",
                },
            ];
        }

        if (await this.fileExists(path)) {
            if (!(await this.confirmAccess("fs_write_file", `overwrite existing file "${path}"`))) {
                return this.accessDenied();
            }
            if (!this.directoryHandle) {
                return [
                    {
                        type: "text",
                        text: "No directory selected. Use fs_select_directory first.",
                    },
                ];
            }
        }

        const fileHandle = await this.getFileHandle(path, true);
        const writable = await fileHandle.createWritable();
        await this.writeAndClose(writable, content);

        return [
            {
                type: "text",
                text: `Successfully wrote ${content.length} characters to ${path}`,
            },
        ];
    }

    private async listDirectory(path: string): Promise<RPCToolCallContent[]> {
        if (!this.directoryHandle) {
            return [
                {
                    type: "text",
                    text: "No directory selected. Use fs_select_directory first.",
                },
            ];
        }

        const dirHandle = path ? await this.getDirectoryHandle(path) : this.directoryHandle;
        const entries: string[] = [];

        for await (const [name, handle] of dirHandle.entries()) {
            const type = handle.kind === "directory" ? "[DIR]" : "[FILE]";
            entries.push(`${type} ${name}`);
        }

        return [
            {
                type: "text",
                text: entries.length > 0 ? entries.join("\n") : "Directory is empty",
            },
        ];
    }

    private async createDirectory(path: string): Promise<RPCToolCallContent[]> {
        if (!this.directoryHandle) {
            return [
                {
                    type: "text",
                    text: "No directory selected. Use fs_select_directory first.",
                },
            ];
        }

        await this.getDirectoryHandle(path, true);

        return [
            {
                type: "text",
                text: `Successfully created directory: ${path}`,
            },
        ];
    }

    private async deleteFileUnconfirmed(path: string): Promise<void> {
        const pathParts = this.parsePathParts(path);
        const fileName = pathParts.pop();
        if (!fileName) {
            throw new DOMException("Invalid file path", "NotFoundError");
        }

        let currentDir = this.directoryHandle!;
        for (const part of pathParts) {
            currentDir = await currentDir.getDirectoryHandle(part);
        }

        await currentDir.removeEntry(fileName);
    }

    private async deleteFile(path: string): Promise<RPCToolCallContent[]> {
        if (!this.directoryHandle) {
            return [
                {
                    type: "text",
                    text: "No directory selected. Use fs_select_directory first.",
                },
            ];
        }

        if (!(await this.confirmAccess("fs_delete_file", `delete file "${path}"`))) {
            return this.accessDenied();
        }
        if (!this.directoryHandle) {
            return [
                {
                    type: "text",
                    text: "No directory selected. Use fs_select_directory first.",
                },
            ];
        }

        await this.deleteFileUnconfirmed(path);

        return [
            {
                type: "text",
                text: `Successfully deleted: ${path}`,
            },
        ];
    }

    private async getFileHandle(path: string, create = false): Promise<FileSystemFileHandle> {
        const pathParts = this.parsePathParts(path);
        const fileName = pathParts.pop();
        if (!fileName) {
            throw new DOMException("Invalid file path", "NotFoundError");
        }

        let currentDir = this.directoryHandle!;
        for (const part of pathParts) {
            currentDir = await currentDir.getDirectoryHandle(part, { create });
        }

        return await currentDir.getFileHandle(fileName, { create });
    }

    private async getDirectoryHandle(path: string, create = false): Promise<FileSystemDirectoryHandle> {
        const pathParts = this.parsePathParts(path);

        let currentDir = this.directoryHandle!;
        for (const part of pathParts) {
            currentDir = await currentDir.getDirectoryHandle(part, { create });
        }

        return currentDir;
    }

    private async searchFiles(args: {
        pattern?: string;
        content?: string;
        path?: string;
        maxDepth?: number;
        caseSensitive?: boolean;
    }): Promise<RPCToolCallContent[]> {
        if (!this.directoryHandle) {
            return [
                {
                    type: "text",
                    text: "No directory available. Directory selection may have been cancelled or failed.",
                },
            ];
        }

        const searchPath = args.path || "";
        const maxDepth = args.maxDepth || 10;
        const caseSensitive = args.caseSensitive || false;
        const results: string[] = [];

        const searchDir = searchPath ? await this.getDirectoryHandle(searchPath) : this.directoryHandle;

        const prefix = this.parsePathParts(searchPath).join("/");
        const matcher = args.pattern ? createGlobMatcher(args.pattern, caseSensitive) : undefined;
        const content = caseSensitive ? args.content : args.content?.toLowerCase();
        await this.searchInDirectory(searchDir, matcher, content, prefix, maxDepth, caseSensitive, results);

        return [
            {
                type: "text",
                text:
                    results.length > 0 ? `Found ${results.length} matches:\n${results.join("\n")}` : "No matches found",
            },
        ];
    }

    private async searchInDirectory(
        dirHandle: FileSystemDirectoryHandle,
        matcher?: (name: string) => boolean,
        content?: string,
        currentPath: string = "",
        maxDepth: number = 10,
        caseSensitive: boolean = false,
        results: string[] = [],
    ): Promise<void> {
        if (maxDepth <= 0) return;

        for await (const [name, handle] of dirHandle.entries()) {
            const fullPath = currentPath ? `${currentPath}/${name}` : name;

            if (handle.kind === "file") {
                let matches = matcher?.(name);
                if (!matches && content) {
                    try {
                        matches = await this.fileContains(await handle.getFile(), content, caseSensitive);
                    } catch {
                        // Skip files that can't be read.
                    }
                }

                if (matches || (!matcher && !content)) {
                    results.push(fullPath);
                }
            } else if (handle.kind === "directory") {
                await this.searchInDirectory(handle, matcher, content, fullPath, maxDepth - 1, caseSensitive, results);
            }
        }
    }

    /** Keep UTF-8 and matches spanning slices intact. A name match already skipped this read. */
    private async fileContains(file: File, query: string, caseSensitive: boolean): Promise<boolean> {
        const chunkSize = 64 * 1024;
        // Greek final sigma depends on surrounding letters across arbitrarily many combining marks.
        if (file.size <= chunkSize || (!caseSensitive && /[σς]/.test(query))) {
            const text = await file.text();
            return (caseSensitive ? text : text.toLowerCase()).includes(query);
        }
        const decoder = new TextDecoder();
        let overlap = "";
        for (let start = 0; start < file.size; start += chunkSize) {
            const end = start + chunkSize;
            const bytes = await file.slice(start, end).arrayBuffer();
            const chunk = decoder.decode(bytes, { stream: end < file.size });
            const text = overlap + (caseSensitive ? chunk : chunk.toLowerCase());
            if (text.includes(query)) return true;
            overlap = query.length > 1 ? text.slice(1 - query.length) : "";
        }
        return false;
    }

    /** A failed write or close aborts the writable, which drops its swap file and lock at once, then rethrows. */
    private async writeAndClose(writable: FileSystemWritableFileStream, data: string | Blob): Promise<void> {
        try {
            await writable.write(data);
            await writable.close();
        } catch (error) {
            try {
                await writable.abort();
            } catch {}
            throw error;
        }
    }

    private async copyFileUnconfirmed(source: string, destination: string): Promise<void> {
        const sourceHandle = await this.getFileHandle(source);
        const file = await sourceHandle.getFile();

        const destHandle = await this.getFileHandle(destination, true);
        const writable = await destHandle.createWritable();
        // File is a Blob. Let the browser copy it without a full JavaScript buffer.
        await this.writeAndClose(writable, file);
    }

    private async copyFile(source: string, destination: string): Promise<RPCToolCallContent[]> {
        if (!this.directoryHandle) {
            return [
                {
                    type: "text",
                    text: "No directory available. Directory selection may have been cancelled or failed.",
                },
            ];
        }

        const sourceHandle = await this.getExistingFileHandle(source);
        const destHandle = await this.getExistingFileHandle(destination);
        if (await this.isSameFileEntry(source, destination, sourceHandle, destHandle)) {
            return this.sameEntryRefusal(source, destination);
        }

        if (destHandle !== null) {
            if (!(await this.confirmAccess("fs_copy_file", `overwrite existing file "${destination}"`))) {
                return this.accessDenied();
            }
            if (!this.directoryHandle) {
                return [
                    {
                        type: "text",
                        text: "No directory available. Directory selection may have been cancelled or failed.",
                    },
                ];
            }
            const latestSourceHandle = await this.getExistingFileHandle(source);
            const latestDestHandle = await this.getExistingFileHandle(destination);
            if (await this.isSameFileEntry(source, destination, latestSourceHandle, latestDestHandle)) {
                return this.sameEntryRefusal(source, destination);
            }
        }

        await this.copyFileUnconfirmed(source, destination);

        return [
            {
                type: "text",
                text: `Successfully copied ${source} to ${destination}`,
            },
        ];
    }

    private async moveFile(source: string, destination: string): Promise<RPCToolCallContent[]> {
        if (!this.directoryHandle) {
            return [
                {
                    type: "text",
                    text: "No directory available. Directory selection may have been cancelled or failed.",
                },
            ];
        }

        const sourceHandle = await this.getExistingFileHandle(source);
        const destHandle = await this.getExistingFileHandle(destination);
        if (await this.isSameFileEntry(source, destination, sourceHandle, destHandle)) {
            return this.sameEntryRefusal(source, destination);
        }

        const destinationExists = destHandle !== null;
        const action = destinationExists
            ? `move file "${source}" to "${destination}" (overwriting existing file)`
            : `move file "${source}" to "${destination}"`;
        if (!(await this.confirmAccess("fs_move_file", action))) {
            return this.accessDenied();
        }
        if (!this.directoryHandle) {
            return [
                {
                    type: "text",
                    text: "No directory available. Directory selection may have been cancelled or failed.",
                },
            ];
        }

        const latestSourceHandle = await this.getExistingFileHandle(source);
        const latestDestHandle = await this.getExistingFileHandle(destination);
        if (await this.isSameFileEntry(source, destination, latestSourceHandle, latestDestHandle)) {
            return this.sameEntryRefusal(source, destination);
        }

        // Confirm once at entry, then run the internal copy and source removal directly.
        await this.copyFileUnconfirmed(source, destination);
        await this.deleteFileUnconfirmed(source);

        return [
            {
                type: "text",
                text: `Successfully moved ${source} to ${destination}`,
            },
        ];
    }

    private async getFileInfo(path: string): Promise<RPCToolCallContent[]> {
        if (!this.directoryHandle) {
            return [
                {
                    type: "text",
                    text: "No directory available. Directory selection may have been cancelled or failed.",
                },
            ];
        }

        try {
            const fileHandle = await this.getFileHandle(path);
            const file = await fileHandle.getFile();

            const info = [
                `File: ${path}`,
                `Name: ${file.name}`,
                `Size: ${this.formatBytes(file.size)}`,
                `Type: ${file.type || "Unknown"}`,
                `Last Modified: ${new Date(file.lastModified).toLocaleString()}`,
            ];

            return [
                {
                    type: "text",
                    text: info.join("\n"),
                },
            ];
        } catch (error) {
            // Try as directory
            try {
                const dirHandle = await this.getDirectoryHandle(path);
                let fileCount = 0;
                let dirCount = 0;

                for await (const [name, handle] of dirHandle.entries()) {
                    if (handle.kind === "file") fileCount++;
                    else dirCount++;
                }

                const info = [`Directory: ${path}`, `Files: ${fileCount}`, `Subdirectories: ${dirCount}`];

                return [
                    {
                        type: "text",
                        text: info.join("\n"),
                    },
                ];
            } catch (dirError) {
                return [
                    {
                        type: "text",
                        text: `Path not found: ${path}`,
                    },
                ];
            }
        }
    }

    private formatBytes(bytes: number): string {
        if (bytes === 0) return "0 Bytes";
        const k = 1024;
        const sizes = ["Bytes", "KB", "MB", "GB"];
        const i = Math.floor(Math.log(bytes) / Math.log(k));
        return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + " " + sizes[i];
    }

    private async findDuplicates(path: string, byContent: boolean): Promise<RPCToolCallContent[]> {
        if (!this.directoryHandle) {
            return [
                {
                    type: "text",
                    text: "No directory available. Directory selection may have been cancelled or failed.",
                },
            ];
        }

        const searchDir = path ? await this.getDirectoryHandle(path) : this.directoryHandle;
        const files: { path: string; name: string; content?: string; hash?: string }[] = [];

        const prefix = this.parsePathParts(path).join("/");
        await this.collectFiles(searchDir, prefix, files);

        if (byContent) {
            // Group by content hash
            const hashMap = new Map<string, string[]>();

            for (const file of files) {
                try {
                    const fileHandle = await this.getFileHandle(file.path);
                    const fileObj = await fileHandle.getFile();
                    const arrayBuffer = await fileObj.arrayBuffer();
                    const hash = await this.generateHash(arrayBuffer);

                    if (!hashMap.has(hash)) {
                        hashMap.set(hash, []);
                    }
                    hashMap.get(hash)!.push(file.path);
                } catch (error) {
                    // Skip files that can't be read
                }
            }

            const duplicates: string[] = [];
            for (const [hash, paths] of hashMap) {
                if (paths.length > 1) {
                    duplicates.push(`Duplicate content (${paths.length} files):`);
                    paths.forEach((p) => duplicates.push(`  ${p}`));
                    duplicates.push("");
                }
            }

            return [
                {
                    type: "text",
                    text: duplicates.length > 0 ? duplicates.join("\n") : "No duplicate files found by content",
                },
            ];
        } else {
            // Group by name
            const nameMap = new Map<string, string[]>();

            for (const file of files) {
                if (!nameMap.has(file.name)) {
                    nameMap.set(file.name, []);
                }
                nameMap.get(file.name)!.push(file.path);
            }

            const duplicates: string[] = [];
            for (const [name, paths] of nameMap) {
                if (paths.length > 1) {
                    duplicates.push(`Duplicate name "${name}" (${paths.length} files):`);
                    paths.forEach((p) => duplicates.push(`  ${p}`));
                    duplicates.push("");
                }
            }

            return [
                {
                    type: "text",
                    text: duplicates.length > 0 ? duplicates.join("\n") : "No duplicate files found by name",
                },
            ];
        }
    }

    private async collectFiles(
        dirHandle: FileSystemDirectoryHandle,
        currentPath: string,
        files: { path: string; name: string }[],
    ): Promise<void> {
        for await (const [name, handle] of dirHandle.entries()) {
            const fullPath = currentPath ? `${currentPath}/${name}` : name;

            if (handle.kind === "file") {
                files.push({ path: fullPath, name });
            } else if (handle.kind === "directory") {
                await this.collectFiles(handle, fullPath, files);
            }
        }
    }

    private async generateHash(buffer: ArrayBuffer): Promise<string> {
        const hashBuffer = await crypto.subtle.digest("SHA-256", buffer);
        const hashArray = Array.from(new Uint8Array(hashBuffer));
        return hashArray.map((b) => b.toString(16).padStart(2, "0")).join("");
    }

    private async getTreeView(path: string, maxDepth: number, showHidden: boolean): Promise<RPCToolCallContent[]> {
        if (!this.directoryHandle) {
            return [
                {
                    type: "text",
                    text: "No directory available. Directory selection may have been cancelled or failed.",
                },
            ];
        }

        const searchDir = path ? await this.getDirectoryHandle(path) : this.directoryHandle;
        const tree: string[] = [];

        await this.buildTree(searchDir, "", maxDepth, showHidden, tree);

        return [
            {
                type: "text",
                text: tree.length > 0 ? tree.join("\n") : "Empty directory",
            },
        ];
    }

    private async buildTree(
        dirHandle: FileSystemDirectoryHandle,
        prefix: string,
        maxDepth: number,
        showHidden: boolean,
        tree: string[],
    ): Promise<void> {
        if (maxDepth <= 0) return;

        const entries: [string, FileSystemHandle][] = [];
        for await (const entry of dirHandle.entries()) {
            entries.push(entry);
        }

        // Filter hidden files if needed
        const filteredEntries = showHidden ? entries : entries.filter(([name]) => !name.startsWith("."));

        // Sort: directories first, then files
        filteredEntries.sort(([nameA, handleA], [nameB, handleB]) => {
            if (handleA.kind !== handleB.kind) {
                return handleA.kind === "directory" ? -1 : 1;
            }
            return nameA.localeCompare(nameB);
        });

        for (let i = 0; i < filteredEntries.length; i++) {
            const [name, handle] = filteredEntries[i];
            const isLast = i === filteredEntries.length - 1;
            const connector = isLast ? "└── " : "├── ";
            const icon = handle.kind === "directory" ? "📁 " : "📄 ";

            tree.push(`${prefix}${connector}${icon}${name}`);

            if (handle.kind === "directory") {
                const newPrefix = prefix + (isLast ? "    " : "│   ");
                await this.buildTree(handle as FileSystemDirectoryHandle, newPrefix, maxDepth - 1, showHidden, tree);
            }
        }
    }
}
