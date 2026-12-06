import { pluginNeededForAuxRequests, type RisuPlugin } from "../../../shared/plugins.ts";
import { language } from "../../lang";
import { preference } from "../network/preference";
import { settings } from "../storage/settingsViews.svelte";

/**
 * Plugins this device does not load. The list of internal plugin names ("off here") lives in this
 * browser's localStorage, shared by the tabs of one origin and never synced, so one device can skip
 * a plugin that every other device still runs; the synced `enabled` flag keeps its meaning for
 * every device. A plugin that is off here can be loaded for now: the name joins the page's `asked`
 * set until the next page load. It stays withheld until that tab's guest startup settles. Removing
 * a name from the device list also withholds it while its guest starts in this tab.
 *
 * A withheld plugin is an enabled API `3.0` entry that is off here without a load for now, or is
 * starting after a device list action. It would run on another device, so a full-history rule must not
 * count it. The withheld state changes with the list (this tab's writes and other tabs' `storage`
 * events), with startup, and with the plugin record; record changes reach
 * `checkWithheldChange` through the watch in `plugins.svelte.ts`, which the boot always loads.
 *
 * This module loads the plugin runtime only through dynamic imports, so send and event-feed code
 * can import it without loading the runtime. Of the network modules it imports only `preference.ts`,
 * so `handoff.ts` and `eventFeed.ts` can subscribe to `onWithheldChange` while they load.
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
/** One completion per name, invalidated by a newer device-list action. */
const starting = new Map<string, { settle: () => void; fromOtherTab: boolean }>();
/**
 * Each withheld listener with the withheld names it last heard about, first the state when it subscribed: a
 * listener that subscribes after a change no check has seen yet (the plugin record before its watch ran) is
 * not told about that change.
 */
const withheldListeners = new Map<() => void, string>();
const elsewhereListeners = new Set<(reactivated: readonly string[]) => void>();
let subscribed = false;
let writingHere = false;

function beginDevicePluginStartup(name: string, fromOtherTab = false): () => void {
    const settle = () => {
        if (starting.get(name)?.settle !== settle) return;
        starting.delete(name);
        checkWithheldChange();
    };
    starting.set(name, { settle, fromOtherTab });
    return settle;
}

/** Records reactivation by another tab before its deferred reload can start. */
export function reactivateDevicePlugin(name: string): void {
    beginDevicePluginStartup(name, true);
}

/** Captures the completion that the deferred loader owns. Local actions await their own loads. */
export function pendingDevicePluginStartup(name: string): (() => void) | undefined {
    const startup = starting.get(name);
    if (startup?.fromOtherTab) return startup.settle;
}

function call(listener: () => void): void {
    try {
        listener();
    } catch (error) {
        console.error(error);
    }
}

stored.subscribe((value) => {
    const previous = offHere;
    offHere = parseList(value);
    if (!subscribed) return;
    if (!writingHere) {
        const reactivated = previous.filter((name) => !offHere.includes(name));
        for (const name of reactivated) {
            asked.delete(name);
            starting.delete(name);
        }
        for (const name of offHere) {
            if (!previous.includes(name)) starting.delete(name);
        }
        for (const listener of [...elsewhereListeners]) call(() => listener(reactivated));
    }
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
 * the tab's plugins. When reactivating an enabled plugin, waits for its guest startup to settle.
 */
export async function setPluginOffHere(name: string, off: boolean): Promise<void> {
    const listed = offHere.includes(name);
    if (listed === off && !asked.has(name)) return;
    asked.delete(name);
    starting.delete(name);
    const settle =
        !off && settings.plugins?.some((plugin) => plugin.name === name && plugin.enabled && plugin.version === "3.0")
            ? beginDevicePluginStartup(name)
            : undefined;
    if (listed !== off) {
        writeList(off ? [...offHere, name] : offHere.filter((listedName) => listedName !== name));
    }
    checkWithheldChange();
    const { loadPlugins, pluginsStarted } = await import("./plugins.svelte");
    await loadPlugins();
    if (settle) {
        await pluginsStarted(name);
        settle();
    }
}

/**
 * Loads a plugin that is off here until the page reloads, and resolves once the startup that
 * followed settled. A failed load rejects and leaves the plugin loading (still withheld).
 */
export async function loadPluginForNow(name: string): Promise<void> {
    if (!pluginOffHere(name) || (asked.has(name) && !starting.has(name))) return;
    const settle = beginDevicePluginStartup(name);
    asked.add(name);
    checkWithheldChange();
    const { loadPlugins, pluginsStarted } = await import("./plugins.svelte");
    await loadPlugins();
    await pluginsStarted(name);
    settle();
}

/** Whether the tab's plugin loader runs this entry: enabled, API `3.0`, and not off here unless loaded for now. */
export function pluginLoadsHere(plugin: RisuPlugin): boolean {
    return !!plugin.enabled && plugin.version === "3.0" && (!pluginOffHere(plugin.name) || asked.has(plugin.name));
}

/** Whether this enabled API `3.0` entry is off here or still starting after a device-list action. */
export function pluginWithheld(plugin: RisuPlugin): boolean {
    return (
        !!plugin.enabled &&
        plugin.version === "3.0" &&
        (starting.has(plugin.name) || (pluginOffHere(plugin.name) && !asked.has(plugin.name)))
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
 * created, on both answer routes), stored-message translation, and Iris's question (before it leaves
 * the input). A plugin's own model request (`requestChatDataMain`) runs no replacer and does not ask it.
 */
export function auxRequestRefusal(): string | null {
    const names = withheldPlugins()
        .filter(pluginNeededForAuxRequests)
        .map((plugin) => plugin.displayName || plugin.name);
    return names.length === 0 ? null : language.devicePlugins.auxRequestRefused(names.join(", "), names.length);
}

/**
 * The refusal of a send that would generate on this tab: `null`, or while any plugin is withheld, a
 * message that names the withheld plugins, says a send from this device would run without them, and
 * gives the ways on (remote send, or a load for now). A device cannot know which hooks a plugin it did
 * not load would register, so any withheld plugin refuses. `sendChatOnServer` asks it for every kind but
 * the previews; the callers that append a message or remove replies before they send (the plugin API's
 * `sendChat`, DevTool's Autopilot, the PO send loop, the reroll by removal) ask it first.
 */
export function localSendRefusal(): string | null {
    const names = withheldPluginNames();
    return names.length === 0 ? null : language.devicePlugins.localSendRefused(names.join(", "), names.length);
}

/**
 * The composer's refusal (Send, Continue and the draft send), asked before it consumes anything: `null`
 * when the send can go through a remote host, else `localSendRefusal()`. The screen passes the routing
 * facts, read when the send is pressed: the `remoteSend` and `hostMode` preferences, whether the
 * serialized composer text is empty, and whether the send is a Continue that names the chat's last
 * message. A host can take it when remote send is on, this tab is not in host mode, and the input is
 * not empty or the Continue names a message (as `remoteSendEligible` decides for the send it builds).
 */
export function composerSendRefusal(route: {
    remoteSend: boolean;
    hostMode: boolean;
    emptyInput: boolean;
    anchoredContinue: boolean;
}): string | null {
    const relayed = route.remoteSend && !route.hostMode && (!route.emptyInput || route.anchoredContinue);
    return relayed ? null : localSendRefusal();
}

/**
 * The previews' note: `null`, or while a plugin is withheld, one plain-text line naming the withheld
 * plugins, which the preview job ran without. The DevTool preview, the `previewRequest` hotkey and the
 * Structured Memory preview tab read it when they show their result.
 */
export function withheldPreviewNote(): string | null {
    const names = withheldPluginNames();
    return names.length === 0 ? null : language.devicePlugins.previewNote(names.join(", "), names.length);
}

/**
 * `withheldPreviewNote()` as the first paragraph of a Markdown preview (`alertMd`), with every ASCII
 * punctuation mark escaped so a plugin's name renders as written; `""` without a withheld plugin.
 */
export function withheldPreviewNoteMarkdown(): string {
    const note = withheldPreviewNote();
    return note === null ? "" : `${note.replace(/[!-/:-@[-`{-~]/g, "\\$&")}\n\n`;
}

function withheldKey(): string {
    return JSON.stringify(withheldPlugins().map((plugin) => plugin.name));
}

/**
 * Calls `listener` whenever the set of withheld plugins differs from the one it last heard about (at first, the
 * set when it subscribed); returns the unsubscribe function.
 */
export function onWithheldChange(listener: () => void): () => void {
    withheldListeners.set(listener, withheldKey());
    return () => {
        withheldListeners.delete(listener);
    };
}

/** Recomputes the withheld plugins and notifies each listener whose last heard state differs. */
export function checkWithheldChange(): void {
    if (withheldListeners.size === 0) return;
    const key = withheldKey();
    for (const [listener, heard] of [...withheldListeners]) {
        if (heard === key || withheldListeners.get(listener) !== heard) continue;
        withheldListeners.set(listener, key);
        call(listener);
    }
}

/** Calls `listener` with the names another tab removed from this device's list on each change. */
export function onDeviceListChangedElsewhere(listener: (reactivated: readonly string[]) => void): () => void {
    elsewhereListeners.add(listener);
    return () => {
        elsewhereListeners.delete(listener);
    };
}
