import { pluginNeededForAuxRequests, type RisuPlugin } from "../../../shared/plugins.ts";
import { language } from "../../lang";
import { preference } from "../network/handoff";
import { settings } from "../storage/settingsViews.svelte";

/**
 * Plugins this device does not load. The list of internal plugin names ("off here") lives in this
 * browser's localStorage, shared by the tabs of one origin and never synced, so one device can skip
 * a plugin that every other device still runs; the synced `enabled` flag keeps its meaning for
 * every device. A plugin that is off here can be loaded for now: the name joins the page's `asked`
 * set until the next page load, and joins `ready` once the plugin startup that followed its load
 * settled, whatever its outcome. Both page sets only hold names still in the list.
 *
 * A withheld plugin is an enabled API `3.0` entry that is off here and not (asked and ready): it
 * would run on another device but does not run in this tab yet, so a full-history rule must not
 * count it. The withheld state changes with the list (this tab's writes and other tabs' `storage`
 * events), with the page sets, and with the plugin record; record changes reach
 * `checkWithheldChange` through the watch in `plugins.svelte.ts`, which the boot always loads.
 *
 * This module loads the plugin runtime only through dynamic imports, so send and event-feed code
 * can import it without loading the runtime.
 */

const stored = preference<string>("risu-plugins-off-here", "[]");

/** A stored value that is not a JSON array of strings reads as the empty list. */
function parseList(value: string): string[] {
    try {
        const parsed: unknown = JSON.parse(value);
        if (Array.isArray(parsed) && parsed.every((name) => typeof name === "string")) return parsed;
    } catch {}
    return [];
}

let offHere: string[] = [];
/** Names asked to load for now on this page. */
const asked = new Set<string>();
/** Asked names whose startup settled after their load. */
const ready = new Set<string>();
/** Per-name counters: a pending load for now marks its name ready only while its counter is unchanged. */
const generations = new Map<string, number>();
const withheldListeners = new Set<() => void>();
const elsewhereListeners = new Set<() => void>();
/** The withheld names listeners last heard about; set when the first listener subscribes. */
let notifiedWithheld: string | undefined;
let subscribed = false;
let writingHere = false;

function generationOf(name: string): number {
    return generations.get(name) ?? 0;
}

function invalidate(name: string): void {
    generations.set(name, generationOf(name) + 1);
}

function notify(listeners: Set<() => void>): void {
    for (const listener of [...listeners]) {
        try {
            listener();
        } catch (error) {
            console.error(error);
        }
    }
}

stored.subscribe((value) => {
    offHere = parseList(value);
    for (const name of asked) {
        if (offHere.includes(name)) continue;
        invalidate(name);
        asked.delete(name);
        ready.delete(name);
    }
    if (!subscribed) return;
    if (!writingHere) notify(elsewhereListeners);
    checkWithheldChange();
});
subscribed = true;

function writeList(names: string[]): void {
    writingHere = true;
    try {
        stored.set(JSON.stringify([...new Set(names)]));
    } finally {
        writingHere = false;
    }
}

/** Whether this device's list names the plugin. */
export function pluginOffHere(name: string): boolean {
    return offHere.includes(name);
}

/**
 * Turns a plugin off or back on for this device and drops any load for now of it, then reloads
 * the tab's plugins. Resolves without loading when neither the list nor the page sets changed.
 */
export async function setPluginOffHere(name: string, off: boolean): Promise<void> {
    const listed = offHere.includes(name);
    const inPage = asked.has(name) || ready.has(name);
    invalidate(name);
    asked.delete(name);
    ready.delete(name);
    if (listed !== off) {
        writeList(off ? [...offHere, name] : offHere.filter((listedName) => listedName !== name));
    } else if (!inPage) {
        return;
    }
    checkWithheldChange();
    const { loadPlugins } = await import("./plugins.svelte");
    await loadPlugins();
}

/**
 * Loads a plugin that is off here until the page reloads, and resolves once the startup that
 * followed settled. A failed load rejects and leaves the plugin loading (still withheld).
 */
export async function loadPluginForNow(name: string): Promise<void> {
    if (!pluginOffHere(name) || ready.has(name)) return;
    const generation = generationOf(name);
    asked.add(name);
    checkWithheldChange();
    const { loadPlugins, pluginsStarted } = await import("./plugins.svelte");
    await loadPlugins();
    await pluginsStarted();
    if (generationOf(name) !== generation || !asked.has(name)) return;
    ready.add(name);
    checkWithheldChange();
}

/** Whether the tab's plugin loader runs this entry: enabled, API `3.0`, and not off here unless loaded for now. */
export function pluginLoadsHere(plugin: RisuPlugin): boolean {
    return !!plugin.enabled && plugin.version === "3.0" && (!pluginOffHere(plugin.name) || asked.has(plugin.name));
}

/** Whether this enabled API `3.0` entry is off here and not yet started by a load for now. */
export function pluginWithheld(plugin: RisuPlugin): boolean {
    return (
        !!plugin.enabled &&
        plugin.version === "3.0" &&
        pluginOffHere(plugin.name) &&
        !(asked.has(plugin.name) && ready.has(plugin.name))
    );
}

/** The withheld entries of the plugin list, in list order. */
export function withheldPlugins(): RisuPlugin[] {
    return (settings.plugins ?? []).filter(pluginWithheld);
}

/** Whether any entry of the plugin list is withheld here. */
export function pluginsWithheldHere(): boolean {
    return withheldPlugins().length > 0;
}

/** The display names of the withheld entries, for messages. */
export function withheldPluginNames(): string[] {
    return withheldPlugins().map((plugin) => plugin.displayName || plugin.name);
}

/**
 * The refusal of the tab's auxiliary LLM requests: `null`, or while withheld plugins have their
 * "needed for auxiliary requests" switch on, a message that names them (in list order) and says how
 * to load them for now. Each entry point asks it before anything else: `requestChatData` (so the
 * chat is not pinned and no hook or replacer runs), the OOC question (before its exchange is
 * created, on both answer routes) and Iris's question (before it leaves the input). A plugin's own
 * model request (`requestChatDataMain`) runs no replacer and does not ask it.
 */
export function auxRequestRefusal(): string | null {
    const names = withheldPlugins()
        .filter(pluginNeededForAuxRequests)
        .map((plugin) => plugin.displayName || plugin.name);
    return names.length === 0 ? null : language.devicePlugins.auxRequestRefused(names.join(", "), names.length);
}

function withheldKey(): string {
    return JSON.stringify(withheldPlugins().map((plugin) => plugin.name));
}

/** Calls `listener` whenever the set of withheld plugins changes; returns the unsubscribe function. */
export function onWithheldChange(listener: () => void): () => void {
    notifiedWithheld ??= withheldKey();
    withheldListeners.add(listener);
    return () => {
        withheldListeners.delete(listener);
    };
}

/** Recomputes the withheld plugins and notifies the listeners when they differ from the last notified state. */
export function checkWithheldChange(): void {
    if (withheldListeners.size === 0) {
        notifiedWithheld = undefined;
        return;
    }
    const key = withheldKey();
    if (key === notifiedWithheld) return;
    notifiedWithheld = key;
    notify(withheldListeners);
}

/** Calls `listener` after another tab changed this device's list; returns the unsubscribe function. */
export function onDeviceListChangedElsewhere(listener: () => void): () => void {
    elsewhereListeners.add(listener);
    return () => {
        elsewhereListeners.delete(listener);
    };
}
