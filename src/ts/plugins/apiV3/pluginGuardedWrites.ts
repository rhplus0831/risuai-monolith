// What a plugin may not save on its dbWrite permission alone, because it lets text or keys leave the app in a new way.
import { language } from "src/lang";
import { normalizeOpenAITTSBaseURL } from "../../../../shared/auxTargets.ts";
import { isJsonData } from "../../../../shared/mutationValidation.ts";
import { settings } from "../../storage/settingsViews.svelte";

type Fields = Record<string, any>;

/** `what` names the record and its field, a Yes covers `value`, and `text` is the line in the question. */
export type GuardedChange = { what: string; value: string; text: string; undo: () => void };

type Guard = {
    /** What the field lets the record do. A save needs an agreement when it adds to this. */
    allows: (value: any) => string[];
    text: (name: string, value: any) => string;
    /** The field without the change, from what it was. The whole field goes back when this is missing. */
    undo?: (value: any, before: any) => unknown;
};

/** A plugin chooses names and addresses: none may look like the rest of the question or push it out of sight. */
const short = (text: string, length = 100) => text.replace(/\s+/g, " ").slice(0, length);

/** As the network reads it, so look-alike letters and a user name do not hide the server. */
function plainAddress(address: string): string {
    try {
        const { origin, pathname } = new URL(address);
        return short(origin === "null" ? address : origin + pathname, 300);
    } catch {
        return short(address, 300);
    }
}

const speechAddress = (config: any) => normalizeOpenAITTSBaseURL(String(config?.baseURL ?? ""));

const guards: Record<string, Guard> = {
    oaiTTSConfig: {
        allows: (config) => {
            const address = speechAddress(config);
            const targets = address === speechAddress(null) ? [] : [address];
            if (config?.credentialId) targets.push(JSON.stringify([address, config.credentialId]));
            // A voice that is off counts too: the person may switch it on later.
            return config?.enabled ? targets.flatMap((target) => [target, `on ${target}`]) : targets;
        },
        text: (name, config) => {
            const key = settings.credentials?.find(({ id }) => id === config.credentialId);
            return language.pluginGuardedVoice(name, plainAddress(speechAddress(config)), key && short(key.name));
        },
        undo: (config, { baseURL, credentialId, enabled }) => ({ ...config, baseURL, credentialId, enabled }),
    },
    gptSoVitsConfig: {
        allows: (config) => (config?.url ? [String(config.url)] : []),
        text: (name, config) => language.pluginGuardedVoice(name, plainAddress(String(config.url))),
        undo: (config, { url = "" }) => ({ ...config, url }),
    },
};

/**
 * The changes in a record of a save that need an agreement. What the record had stored, or had when the plugin read
 * it, needs none. The question uses the stored name, which the person knows.
 */
export function guardedChanges(record: Fields, stored?: Fields, read = stored): GuardedChange[] {
    return Object.entries(guards).flatMap(([field, { allows, text, undo }]) => {
        // The setter refuses such a value.
        if (!isJsonData(record?.[field], true)) return [];
        const wanted = allows(record?.[field]);
        const had = [...allows(stored?.[field]), ...allows(read?.[field])];
        if (wanted.every((each) => had.includes(each))) return [];
        return {
            what: `character ${record.chaId || record.name}.${field}`,
            value: JSON.stringify(wanted),
            text: text(short(String(stored?.name ?? record.name ?? "")), record[field]),
            undo: () => (record[field] = undo ? undo(record[field], read?.[field] ?? {}) : read?.[field]),
        };
    });
}
