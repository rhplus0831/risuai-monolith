import { untrack } from "svelte";
import { language } from "src/lang";
import { classifyCssImport } from "../../../shared/cssImportPolicy.ts";
import { MAX_MEDIA_SERVERS, normalizeMediaAnswers } from "../../../shared/remoteMedia.ts";
import { findCharacter, updateCharacter } from "../storage/characterStore.svelte";
import { currentCssImportHosts } from "./cssImportTrust.svelte";
import { closedMediaAt, type MayLoad, openRemoteMedia } from "./remoteMedia";

/**
 * Which servers a chat's content may load media from: the person's answers, stored on the character or group that owns
 * the chat, and the question about the others. A server approved for `@import` may send media in every chat.
 */

const approved = (href: string, hosts: readonly string[]) => classifyCssImport(`"${href}"`, hosts).outcome === "allow";

/**
 * What stays open in rendered HTML: files of the built-in font servers, and style sheets from approved servers. The tab
 * keeps that HTML and can show it for another character, so no answer about media goes into it.
 */
export const loadsUnasked: MayLoad = ({ href, imported }) => approved(href, imported ? currentCssImportHosts() : []);

export type MediaGate = ReturnType<typeof mediaGate>;

/** What the content of `chaId` may load now, with a `key` that differs whenever `mayLoad` does. Follows the answers. */
export function mediaGate(chaId?: string) {
    const hosts = currentCssImportHosts();
    const allowed = (chaId && findCharacter(chaId)?.remoteMedia?.allowed) || [];
    const mayLoad: MayLoad = ({ server, href, imported }) =>
        approved(href, hosts) || (!imported && allowed.includes(server));
    return { chaId, key: JSON.stringify([chaId, hosts, allowed]), mayLoad };
}

/** Live entries held by mounted views; kept outside `$state` because Svelte 5.61+ reverts writes in teardown views. */
const activeWaiting = new Set<{ chaId: string; server: string; href: string }>();
/** Reactive snapshot read by `mediaQuestion`. */
let waiting = $state.raw<readonly { chaId: string; server: string; href: string }[]>([]);
/** The servers behind the closed content the person tapped: asked about whatever was answered before. */
let tapped = $state.raw<{ chaId: string; servers: string[] }>();

/** Asks about the servers in `found` (with an example address each) until the returned call. */
export function waitForMedia({ chaId }: MediaGate, found: ReadonlyMap<string, string>): () => void {
    if (!chaId || found.size === 0) return () => {};
    const entries = Array.from(found, ([server, href]) => ({ chaId, server, href }));
    for (const entry of entries) activeWaiting.add(entry);
    untrack(() => (waiting = Array.from(activeWaiting)));
    return () => {
        let removed = false;
        for (const entry of entries) {
            if (activeWaiting.delete(entry)) removed = true;
        }
        if (removed) untrack(() => (waiting = Array.from(activeWaiting)));
    };
}

/** Opens what `gate` lets through in content that is in the page, and asks about the rest until the returned call. */
export function openMedia(root: HTMLElement, gate: MediaGate): () => void {
    const { chaId } = gate;
    const stopWaiting = waitForMedia(gate, openRemoteMedia(root, gate.mayLoad));
    for (const image of root.querySelectorAll("img")) {
        const [server] = closedMediaAt(image).keys();
        if (!server) continue;
        image.style.cursor = "pointer";
        image.title ||= language.remoteMedia.notLoaded.replace("{host}", () => server);
    }
    const tap = ({ target }: Event) => {
        const servers = [...closedMediaAt(target).keys()];
        if (chaId && servers.length > 0) tapped = { chaId, servers };
    };
    root.addEventListener("click", tap);
    return () => {
        stopWaiting();
        root.removeEventListener("click", tap);
    };
}

/** The servers to ask about in a chat of `chaId`. */
export function mediaQuestion(chaId: string): { server: string; href: string }[] {
    const { allowed = [], refused = [], quiet = false } = findCharacter(chaId)?.remoteMedia ?? {};
    const again = tapped?.chaId === chaId ? tapped.servers : [];
    const asked = new Map<string, string>();
    for (const { chaId: owner, server, href } of waiting) {
        if (owner !== chaId || asked.has(server)) continue;
        const answered = quiet || allowed.includes(server) || refused.includes(server);
        if (!answered || again.includes(server)) asked.set(server, href);
    }
    return Array.from(asked, ([server, href]) => ({ server, href }));
}

/** Stores the answers. With `quiet` the content no longer asks by itself; a tap on something closed still does. */
export function answerMedia(chaId: string, allowed: readonly string[], refused: readonly string[], quiet = false) {
    const before = findCharacter(chaId)?.remoteMedia;
    const others = (servers: readonly string[] = []) =>
        servers.filter((server) => !allowed.includes(server) && !refused.includes(server));
    const lists = {
        allowed: [...others(before?.allowed), ...allowed],
        refused: [...others(before?.refused), ...refused],
    };
    // A full list forgets its oldest server, which would be asked about after every answer.
    const full = Math.max(lists.allowed.length, lists.refused.length) > MAX_MEDIA_SERVERS;
    const remoteMedia = { ...before, ...lists, ...(quiet || full ? { quiet: true } : {}) };
    updateCharacter(chaId, { remoteMedia: normalizeMediaAnswers(remoteMedia) });
    tapped = undefined;
}
