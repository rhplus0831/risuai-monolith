import type { DatabaseSync } from "node:sqlite";
import { isValidCharacterTrashTime } from "../../../shared/characters.ts";
import { isPlainObject } from "../../../shared/valueKinds.ts";

/** SQLite also returns 1 for true. Only numeric marks can put a character in the trash. */
export function characterTrashTimes(db: DatabaseSync, check?: () => void) {
    const times = new Map<string, number | null>();
    const rows = db.prepare(`
        SELECT id, CASE WHEN json_type(data, '$.trashTime') IN ('integer', 'real')
            THEN CAST(json_extract(data, '$.trashTime') AS REAL) END AS trashTime
        FROM resources WHERE kind = 'characters' ORDER BY seq
    `);
    for (const row of rows.iterate()) {
        check?.();
        times.set(row.id as string, row.trashTime as number | null);
    }
    return times;
}

export function chatOrder(ids: unknown[], members: string[]) {
    const valid = new Set(members);
    const seen = new Set<string>();
    const dangling: unknown[] = [];
    const kept: string[] = [];
    for (const id of ids) {
        if (typeof id !== "string" || !valid.has(id) || seen.has(id)) dangling.push(id);
        else {
            seen.add(id);
            kept.push(id);
        }
    }
    const missing = members.filter((id) => !seen.has(id));
    return { dangling, missing, ids: [...kept, ...missing] };
}

export function characterOrder(data: unknown[], characters: Map<string, number | null>) {
    const seen = new Set<string>();
    const dangling: string[] = [];
    const keep = (id: string) => {
        if (!characters.has(id) || isValidCharacterTrashTime(characters.get(id)) || seen.has(id)) {
            dangling.push(id);
            return false;
        }
        seen.add(id);
        return true;
    };
    const repaired = data.flatMap((entry) => {
        if (typeof entry === "string") return keep(entry) ? [entry] : [];
        if (isPlainObject(entry) && Array.isArray(entry.data)) {
            return [{ ...entry, data: entry.data.filter((id) => typeof id !== "string" || keep(id)) }];
        }
        return [entry];
    });
    return { dangling, data: repaired };
}
