type Adapter = Pick<typeof import("../resourceSync.svelte"), "startResourceSync" | "stopResourceSync">;

/** A test can boot multiple tabs. Stop every graph before clearing timers or closing its transport. */
export function createResourceSyncLifecycle() {
    const stops = new Set<() => void>();
    return {
        start(sync: Adapter) {
            stops.add(sync.stopResourceSync);
            sync.startResourceSync();
        },
        stopAll() {
            for (const stop of stops) stop();
            stops.clear();
        },
    };
}
