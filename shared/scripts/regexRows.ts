import type { customscript } from "../database.ts";

/** A missing or malformed display name on an older card doesn't affect execution. */
export function hasRegexFields(value: unknown): value is Omit<customscript, "comment"> & { comment?: unknown } {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const script = value as Partial<customscript>;
    return (
        typeof script.type === "string" &&
        typeof script.in === "string" &&
        typeof script.out === "string" &&
        (script.flag === undefined || typeof script.flag === "string") &&
        (script.ableFlag === undefined || typeof script.ableFlag === "boolean")
    );
}

/** Validate the whole regex file before an editor appends rows or a module is created. */
export function readRegexRows(data: unknown): customscript[] | null {
    if (!Array.isArray(data)) return null;
    const scripts: customscript[] = [];
    for (const row of data) {
        if (!hasRegexFields(row)) return null;
        const comment = row.comment ?? "";
        if (typeof comment !== "string") return null;
        scripts.push({ ...row, comment });
    }
    return scripts;
}
