import hljs from "highlight.js/lib/core";
import json from "highlight.js/lib/languages/json";

if (!hljs.getLanguage("json")) {
    hljs.registerLanguage("json", json);
}

/** Each expanded request can contain dozens of multi-megabyte fields. Render one page per field. */
export const LOG_FIELD_PAGE_SIZE = 16 * 1024;

/** Move both sides of a page boundary together if it would split a surrogate pair. */
export function logFieldPage(text: string, page: number): string {
    const boundary = (offset: number) => {
        const code = text.charCodeAt(offset);
        return code >= 0xdc00 && code <= 0xdfff && offset > 0 ? offset - 1 : offset;
    };
    return text.slice(boundary(page * LOG_FIELD_PAGE_SIZE), boundary((page + 1) * LOG_FIELD_PAGE_SIZE));
}

/** Highlight a single-page field, or return null to render plain text through Svelte. */
export function highlightJson(code: string): string | null {
    if (code.length > LOG_FIELD_PAGE_SIZE) return null;
    try {
        return hljs.highlight(code, { language: "json" }).value;
    } catch {
        return null;
    }
}

/**
 * Copies text, with the `execCommand` fallback for a context without the clipboard API. Whether it
 * was copied (the fallback can refuse).
 */
export async function copyText(text: string): Promise<boolean> {
    try {
        await navigator.clipboard.writeText(text);
        return true;
    } catch {
        const textarea = document.createElement("textarea");
        textarea.value = text;
        document.body.appendChild(textarea);
        try {
            textarea.select();
            return document.execCommand("copy");
        } catch {
            return false;
        } finally {
            textarea.remove();
        }
    }
}

/** Milliseconds as `850 ms` below a second, else `12.3 s`. */
export function formatDuration(ms: number): string {
    return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}

/** A byte count as `1.2 KiB`. */
export function formatBytes(bytes: number): string {
    if (bytes < 1024) {
        return `${bytes} B`;
    }
    if (bytes < 1024 * 1024) {
        return `${(bytes / 1024).toFixed(1)} KiB`;
    }
    return `${(bytes / 1024 / 1024).toFixed(1)} MiB`;
}
