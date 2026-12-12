import {
    COLLECTION_FIELDS,
    COLLECTION_KIND,
    COLLECTION_SELECTION_FIELDS,
    SECTION_FIELDS,
    SECTION_KIND,
    type CollectionKind,
} from "../../../../shared/sections.ts";
import type { RecordFields } from "../records.svelte";

const selectionFields: Partial<Record<CollectionKind, string>> = COLLECTION_SELECTION_FIELDS;

/**
 * Moves own data fields from a flat fixture into the records consumed by `initializeRecords`.
 * Accessors and unrelated fields stay on the fixture.
 */
export function takeRecordFields(raw: Record<string, unknown>): RecordFields {
    const fields: RecordFields = {};
    const take = (key: string): { found: boolean; value: unknown } => {
        const descriptor = Object.getOwnPropertyDescriptor(raw, key);
        if (!descriptor || !("value" in descriptor)) {
            return { found: false, value: undefined };
        }
        delete raw[key];
        return { found: true, value: descriptor.value };
    };
    for (const section of Object.values(SECTION_KIND)) {
        const record: Record<string, unknown> = {};
        let any = false;
        for (const field of SECTION_FIELDS[section]) {
            const { found, value } = take(field);
            if (found) {
                any = true;
                if (value !== undefined) {
                    record[field] = value;
                }
            }
        }
        if (any) {
            fields[section] = record;
        }
    }
    const copy = (kind: keyof RecordFields, name: string) => {
        const { found, value } = take(name);
        if (found && value !== undefined) fields[kind] = value;
    };
    copy("presets", "botPresets");
    copy("modules", "modules");
    copy("plugins", "plugins");
    copy("pluginStorage", "pluginCustomStorage");
    for (const kind of Object.values(COLLECTION_KIND)) {
        const field = COLLECTION_FIELDS[kind];
        const selection = selectionFields[kind];
        if (!selection) {
            copy(kind, field);
            continue;
        }
        const items = take(field);
        const selectedId = take(selection);
        if (items.found || selectedId.found) {
            fields[kind] = { items: items.value ?? [], selectedId: selectedId.value ?? null };
        }
    }
    const characters = take("characters");
    if (characters.found) {
        fields.characters = characters.value;
    }
    return fields;
}
