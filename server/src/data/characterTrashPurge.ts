import { setImmediate as yieldImmediate } from "node:timers/promises";
import { ResourceEpochError, ResourceStoreClosedError, type ResourceStore } from "./resourceStore.ts";
import type { MaintenanceGate } from "./snapshots.ts";

function logUnexpectedError(error: unknown) {
    if (!(error instanceof ResourceEpochError || error instanceof ResourceStoreClosedError)) {
        console.error("[Server] Character trash purge failed:", error);
    }
}

/** Deletes expired trashed characters in separate transactions, yielding between candidates. */
export function createCharacterTrashPurge(options: {
    store: ResourceStore;
    gate: Pick<MaintenanceGate, "active">;
    characterHeld: (characterId: string) => boolean;
    now?: () => number;
    firstRunDelayMs?: number;
    intervalMs?: number;
}) {
    const { store, gate, characterHeld, now = Date.now, firstRunDelayMs = 60_000, intervalMs = 3_600_000 } = options;
    let started = false;
    let closed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let active: Promise<number | void> | undefined;

    async function purgeExpiredCharacters(): Promise<number | void> {
        if (closed || gate.active) return;
        const epoch = store.epoch();
        const candidates = store.expiredTrashedCharacters(now());
        let deleted = 0;
        for (const [index, { characterId, revision, trashTime }] of candidates.entries()) {
            if (index > 0) await yieldImmediate();
            if (closed || gate.active) break;
            try {
                const result = store.changeCharacterTrash("delete", { characterId, revision }, epoch, characterHeld, {
                    trashTime,
                    now: now(),
                });
                if (!("error" in result)) deleted++;
            } catch (error) {
                logUnexpectedError(error);
            }
        }
        return deleted;
    }

    async function run(): Promise<number | void> {
        if (closed || active || gate.active) return;
        active = Promise.resolve()
            .then(purgeExpiredCharacters)
            .catch(logUnexpectedError)
            .finally(() => {
                active = undefined;
            });
        return active;
    }

    function schedule(delay: number) {
        timer = setTimeout(() => {
            if (closed) return;
            schedule(intervalMs);
            void run();
        }, delay);
        timer.unref();
    }

    function beginShutdown() {
        closed = true;
        clearTimeout(timer);
        timer = undefined;
    }

    return {
        start() {
            if (started || closed) return;
            started = true;
            schedule(firstRunDelayMs);
        },
        beginShutdown,
        async close(): Promise<void> {
            beginShutdown();
            await active;
        },
        run,
    };
}
