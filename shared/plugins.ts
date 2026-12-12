// Installed plugin records persisted in the database (`plugins`).

interface ProviderPlugin {
    name: string;
    displayName?: string;
    script: string;
    /** Source saved before it can be compiled, such as an update to a disabled plugin. */
    scriptLanguage?: "typescript";
    arguments: { [key: string]: "int" | "string" | string[] };
    realArg: { [key: string]: number | string };
    version?: "3.0";
    customLink: ProviderPluginCustomLink[];
    argMeta: { [key: string]: { [key: string]: string } };
    versionOfPlugin?: string;
    updateURL?: string;
    enabled?: boolean;
    allowedIPC?: string[];
    /** Written by settings only; defaults to false. Plugins cannot grant themselves unsafe legacy writes. */
    allowLegacyUnsafeWrites?: boolean;
    /** Wait before remote-host completion notifications; read through `pluginCompletionQuietMs`, written by settings only, kept by `upsertPlugin`. */
    completionWait?: boolean;
    /** Required quiet time in seconds; read through `pluginCompletionQuietMs`, written by settings only, kept by `upsertPlugin`. */
    completionQuietSeconds?: number;
    /** Run a chat instance per chat; takes effect only with a non-empty key list. Written by settings only, kept by `upsertPlugin`. */
    chatInstances?: boolean;
    /** Plugin storage keys private to each loaded instance; read through `pluginInstanceLocalKeys`, written by settings only, kept by `upsertPlugin`. */
    instanceLocalKeys?: string[];
    /** Refuse the tab's auxiliary LLM requests on a device that withholds this plugin; read through `pluginNeededForAuxRequests`, written by settings only, kept by `upsertPlugin`. */
    neededForAuxRequests?: boolean;
}

/** Reads the user's "needed for auxiliary requests" switch; only `true` turns it on. */
export function pluginNeededForAuxRequests(
    plugin: Pick<RisuPlugin, "neededForAuxRequests"> | null | undefined,
): boolean {
    return plugin?.neededForAuxRequests === true;
}

/** Reads the host-owned opt-in without treating truthy plugin data as consent. */
export function pluginAllowsLegacyUnsafeWrites(
    plugin: Pick<RisuPlugin, "allowLegacyUnsafeWrites"> | null | undefined,
): boolean {
    return plugin?.allowLegacyUnsafeWrites === true;
}

/** The range and default of a plugin's quiet time before a completion notification. */
export const PLUGIN_COMPLETION_QUIET_SECONDS = { min: 1, max: 60, default: 3 } as const;

/** Reads the stored opt-in and returns its defaulted, floored, clamped quiet time in milliseconds. */
export function pluginCompletionQuietMs(plugin: RisuPlugin | null | undefined): number | null {
    if (plugin?.completionWait !== true) return null;
    const seconds =
        typeof plugin.completionQuietSeconds === "number" && Number.isFinite(plugin.completionQuietSeconds)
            ? plugin.completionQuietSeconds
            : PLUGIN_COMPLETION_QUIET_SECONDS.default;
    return (
        Math.min(
            PLUGIN_COMPLETION_QUIET_SECONDS.max,
            Math.max(PLUGIN_COMPLETION_QUIET_SECONDS.min, Math.floor(seconds)),
        ) * 1000
    );
}

/**
 * Plugin storage keys known to be instance guards, by plugin name. Settings offers them as
 * suggestions for the plugin's key list; they never take effect unless the user lists them. The
 * table has no prototype, so a plugin named like an `Object` member finds no row.
 */
export const KNOWN_INSTANCE_LOCAL_KEYS: Readonly<Partial<Record<string, readonly string[]>>> = Object.freeze(
    Object.assign(Object.create(null) as Record<string, readonly string[]>, {
        "Asset Maid": Object.freeze(["asset_maid:v1:active-instance"]),
    }),
);

/**
 * The plugin's effective instance-local key list: string entries only, trimmed, empty ones dropped,
 * duplicates removed, order kept; `[]` for a missing or malformed field.
 */
export function pluginInstanceLocalKeys(plugin: Pick<RisuPlugin, "instanceLocalKeys"> | null | undefined): string[] {
    const stored: unknown = plugin?.instanceLocalKeys;
    if (!Array.isArray(stored)) return [];
    const keys = new Set<string>();
    for (const entry of stored) {
        if (typeof entry !== "string") continue;
        const key = entry.trim();
        if (key !== "") keys.add(key);
    }
    return [...keys];
}

export interface ProviderPluginCustomLink {
    link: string;
    hoverText?: string;
}

/**
 * Installed plugin records. `src/ts/plugins/plugins.svelte.ts` imports only API `3.0`; legacy
 * records with another version (an upstream backup's `2` or `'2.1'`) or none remain persisted but
 * never load, despite the narrower `version` type. `src/lib/Setting/Pages/PluginSettings.svelte`
 * marks them unsupported. The internal `name` is the identity used for updates, arguments,
 * permissions, and IPC allowlists.
 */
export type RisuPlugin = ProviderPlugin;

/** Imported rows can omit the value map. Only an own entry is a configured argument. */
export function pluginArgumentValue(plugin: RisuPlugin | undefined, key: string): string | number | undefined {
    const values = plugin?.realArg;
    return values && Object.hasOwn(values, key) ? values[key] : undefined;
}

/** Retain configured values whose argument types still match after a script replacement. */
export function preservePluginArguments(incoming: RisuPlugin, previous: RisuPlugin): RisuPlugin["realArg"] {
    const keys = new Set([...Object.keys(incoming.realArg ?? {}), ...Object.keys(incoming.arguments ?? {})]);
    return Object.fromEntries(
        [...keys].flatMap((key): [string, number | string][] => {
            const type = incoming.arguments?.[key];
            const beforeType = previous.arguments?.[key];
            const value = pluginArgumentValue(previous, key);
            if (type === "int" && beforeType === "int") {
                if (typeof value === "number") return [[key, value]];
                // Settings stores checkbox states as strings, while plain and radio inputs use numbers.
                if (value === "1" || value === "0") {
                    if (incoming.argMeta?.[key]?.checkbox) return [[key, value]];
                    if (previous.argMeta?.[key]?.checkbox) return [[key, Number(value)]];
                }
            } else if (typeof value === "string") {
                if (type === "string" && beforeType === "string") return [[key, value]];
                if (Array.isArray(type) && Array.isArray(beforeType) && type.includes(value)) return [[key, value]];
            }
            const fallback = pluginArgumentValue(incoming, key);
            return fallback === undefined ? [] : [[key, fallback]];
        }),
    );
}
