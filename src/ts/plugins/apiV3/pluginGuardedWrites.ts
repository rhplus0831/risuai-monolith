// What a plugin may not save on its dbWrite permission alone, because it lets text or keys leave the app in a new way.
import { language } from "src/lang";
import { normalizeOpenAITTSBaseURL } from "../../../../shared/auxTargets.ts";
import { classifyCssImport } from "../../../../shared/cssImportPolicy.ts";
import { shortenMcpAddress } from "../../../../shared/logRedaction.ts";
import { isJsonData } from "../../../../shared/mutationValidation.ts";
import { remoteCssAddresses } from "../../parser/remoteMedia";
import { guiHtmlStyles } from "../../parser/safeHtml";
import { settings } from "../../storage/settingsViews.svelte";
import { textInQuestion } from "./permissionIdentity";

type Fields = Record<string, any>;
type RecordKind = "character" | "module" | "persona";

/** `what` names the record and its field. A Yes covers `value` for one save, or anything until a reload when it is empty. */
export type GuardedChange = { what: string; value: string; text: string; undo: () => void };

type Guard = {
    /** What the field lets the record do. A save needs an agreement when it adds to this. */
    allows: (value: any) => string[];
    text: (name: string, value: any) => string;
    /** The field without the change, from what it was. The whole field goes back when this is missing. */
    undo?: (value: any, before: any) => unknown;
    /** Counts only where Low Level Access is on already. Turning it on is a question of its own. */
    scripts?: true;
};

/** As the network reads it, so look-alike letters and a user name do not hide the server. */
function plainAddress(address: string): string {
    try {
        const { origin, pathname } = new URL(address);
        return textInQuestion(origin === "null" ? address : origin + pathname, 300);
    } catch {
        return textInQuestion(address, 300);
    }
}

const speechAddress = (config: any) => normalizeOpenAITTSBaseURL(String(config?.baseURL ?? ""));

const scripts: Guard = {
    allows: (list) => (Array.isArray(list) ? list.map((trigger) => JSON.stringify(trigger)) : []),
    text: (name) => language.pluginGuardedScripts(name),
    scripts: true,
};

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
            return language.pluginGuardedVoice(
                name,
                plainAddress(speechAddress(config)),
                key && textInQuestion(key.name),
            );
        },
        undo: (config, { baseURL, credentialId, enabled }) => ({ ...config, baseURL, credentialId, enabled }),
    },
    gptSoVitsConfig: {
        allows: (config) => (config?.url ? [String(config.url)] : []),
        text: (name, config) => language.pluginGuardedVoice(name, plainAddress(String(config.url))),
        undo: (config, { url = "" }) => ({ ...config, url }),
    },
    lowLevelAccess: {
        allows: (on) => (on ? ["on"] : []),
        text: (name) => language.pluginGuardedLowLevel(name),
    },
    mcp: {
        allows: (server) => (server?.url ? [String(server.url)] : []),
        text: (name, { url }) => {
            const address = plainAddress(String(url));
            return language.pluginGuardedTools(name, shortenMcpAddress(address) || address);
        },
    },
    triggerscript: scripts,
    trigger: scripts,
};

/**
 * The changes in a record of a save that need an agreement. What the record had stored, or had when the plugin read
 * it, needs none. The question uses the stored name, which the person knows. A persona can bring a module of its own.
 */
export function guardedChanges(kind: RecordKind, record: Fields, stored?: Fields, read = stored): GuardedChange[] {
    const part = (from?: Fields): Fields | undefined => (kind === "persona" ? from?.embeddedModule : from);
    return Object.entries(guards).flatMap(([field, { allows, text, undo, scripts }]) => {
        if (scripts && !part(stored)?.lowLevelAccess) return [];
        const [value, held, before] = [record, stored, read].map((from) => part(from)?.[field]);
        // The setter refuses such a value.
        if (!isJsonData(value, true)) return [];
        const wanted = allows(value);
        const known = new Set([...allows(held), ...allows(before)]);
        if (wanted.every((each) => known.has(each))) return [];
        const path = kind === "persona" ? `embeddedModule.${field}` : field;
        // An answer counts for the record that this id finds, not for what else a plugin writes into one. A new record
        // can come without an id: its name goes in quotes, as it can be the id of another one.
        const id = kind === "character" ? record.chaId : record.id;
        return {
            what: `${kind} ${typeof id === "string" && id ? id : JSON.stringify(record.name)}.${path}`,
            value: scripts ? "" : JSON.stringify(wanted),
            text: text(textInQuestion(stored?.name ?? record.name ?? ""), value),
            undo: () => {
                if (kind === "persona") record.embeddedModule = { ...record.embeddedModule };
                part(record)![field] = undo ? undo(value, before ?? {}) : before;
            },
        };
    });
}

/** The settings whose CSS goes into the page of every device as it is: how to find it in their text, and their names. */
export const styleSettings = {
    customCSS: { styles: (css: string) => [css], label: () => language.customCSS },
    guiHTML: { styles: guiHtmlStyles, label: () => language.chatHTML },
};

/**
 * The servers that every device connects to for such a text, without the font servers that a message may import from.
 * An address that the app cannot read is among them as a "?" and its piece of the text.
 */
export function styleServers(key: keyof typeof styleSettings, text: unknown): Set<string> {
    const addresses = styleSettings[key].styles(String(text ?? "")).flatMap(remoteCssAddresses);
    return new Set(
        addresses.flatMap((address) => {
            if (typeof address === "string") return `?${address}`;
            return classifyCssImport(`"${address.href}"`, []).outcome === "allow" ? [] : address.server;
        }),
    );
}
