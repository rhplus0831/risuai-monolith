import { untrack } from "svelte";
import {
    MAX_ALLOWED_CSS_IMPORT_HOSTS,
    normalizeAllowedCssImportHosts,
    normalizeCssImportHost,
} from "../../../shared/cssImportPolicy.ts";
import { settings } from "../storage/settingsViews.svelte";

export type PendingCssImportHost = { host: string; sampleUrl: string };
export const MAX_PENDING_CSS_IMPORT_HOSTS = 20;
let pending = $state<PendingCssImportHost[]>([]);
let version = $state(0);
let policyKey = "[]";
const dismissed = new Set<string>();
const invalidators = new Set<() => void>();

const allowed = $derived(normalizeAllowedCssImportHosts(settings.ui.allowedCssImportHosts));

/** Sync also runs at the parser boundary, before a settings effect has had a chance to flush. */
export function currentCssImportHosts(): readonly string[] {
    const hosts = allowed;
    untrack(() => {
        const key = JSON.stringify([...hosts].sort());
        if (key === policyKey) return;
        policyKey = key;
        pending = pending.filter(({ host }) => !hosts.includes(host));
        for (const host of hosts) dismissed.delete(host);
        for (const invalidate of invalidators) invalidate();
        version++;
    });
    return hosts;
}

// This tab-lifetime observer also catches synchronized writes and whole-record replacements.
$effect.root(() => {
    $effect(() => {
        currentCssImportHosts();
    });
});

export const cssImportTrust = {
    get pendingCssImportHosts() {
        return pending.filter(({ host }) => !allowed.includes(host));
    },
    get cssImportPolicyVersion() {
        return version;
    },
};

/** The parser registers its bounded cache once; no dependency from this state module back to the parser. */
export function onCssImportPolicyChange(invalidate: () => void) {
    invalidators.add(invalidate);
    return () => invalidators.delete(invalidate);
}

// Collect before prompt dismissal/deduplication; collectors never span async work.
let blockedCollector: ((host: string, url: string) => void) | undefined;
export function collectBlockedCssImports<T>(collect: (host: string, url: string) => void, work: () => T): T {
    const previous = blockedCollector;
    blockedCollector = (host, url) => {
        previous?.(host, url);
        collect(host, url);
    };
    try {
        return work();
    } finally {
        blockedCollector = previous;
    }
}

export function recordBlockedCssImport(host: string, url: string) {
    blockedCollector?.(host, url);
    untrack(() => {
        if (currentCssImportHosts().includes(host) || dismissed.has(host) || pending.some((item) => item.host === host))
            return;
        if (pending.length < MAX_PENDING_CSS_IMPORT_HOSTS) pending = [...pending, { host, sampleUrl: url }];
    });
}

export function allowCssImportHost(input: string): boolean {
    return untrack(() => {
        const host = normalizeCssImportHost(input);
        if (!host) return false;
        const hosts = currentCssImportHosts();
        if (!hosts.includes(host)) {
            if (hosts.length >= MAX_ALLOWED_CSS_IMPORT_HOSTS) return false;
            settings.ui.allowedCssImportHosts = [...hosts, host];
        }
        dismissed.delete(host);
        pending = pending.filter((item) => item.host !== host);
        currentCssImportHosts();
        return true;
    });
}

export function removeCssImportHost(input: string) {
    untrack(() => {
        const host = normalizeCssImportHost(input);
        if (!host) return;
        settings.ui.allowedCssImportHosts = currentCssImportHosts().filter((item) => item !== host);
        currentCssImportHosts();
    });
}

export function dismissPendingCssImportHost(host: string) {
    untrack(() => {
        dismissed.add(host);
        pending = pending.filter((item) => item.host !== host);
    });
}

/** Resets session prompts, preserving persisted approvals and cache entries for deterministic replay tests. */
export function resetCssImportTrustState() {
    untrack(() => {
        dismissed.clear();
        pending = [];
        currentCssImportHosts();
    });
}
