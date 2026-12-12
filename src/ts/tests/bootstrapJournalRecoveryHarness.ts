import { tick } from "svelte";
import { afterEach, beforeAll, beforeEach, vi, expect, type Mock } from "vitest";
import type { DraftJournal } from "../storage/draftJournal";
import { createBootPageEnvironment } from "./bootstrapPage";
import { warmModules } from "../storage/tests/mutationStoresHarness";
import { recoveryBootServer } from "../storage/tests/recoveryBootServer";
import { StoreBackedServer } from "../storage/tests/storeBackedServer";

export const batchPath = (path: string) => path === "/api/resources/batch";
export let server: StoreBackedServer;
export let transport: Awaited<ReturnType<typeof recoveryBootServer>>;
let browser: ReturnType<typeof createBootPageEnvironment>;
export let locks: typeof browser.locks;
export const openPage = () => browser.open();
export const drain = () => browser.drain();
export const otherJournals: DraftJournal[] = [];
export const releases: (() => void)[] = [];

export function latch() {
    let resolve!: () => void;
    const promise = new Promise<void>((done) => {
        resolve = done;
    });
    return { promise, resolve };
}

export async function flush() {
    await tick();
    await browser.page.sync.flushResources();
    await vi.advanceTimersByTimeAsync(500);
    await drain();
}

export const ops = (kind?: string) =>
    server
        .batchBodies()
        .flatMap((body) => body.ops ?? [])
        .filter((op) => !kind || op.kind === kind);

export async function hideUnsent() {
    // A synchronous transport failure leaves the pending batch undispatched, with its before values.
    const keepalive = vi.spyOn(globalThis, "fetch").mockImplementation(() => {
        throw new TypeError("Page closed before keepalive dispatch");
    });
    try {
        window.dispatchEvent(new Event("pagehide"));
        await drain();
    } finally {
        keepalive.mockRestore();
    }
    return browser.page.journal.readOwn();
}

type RecoveryIo = {
    fetch: ((path: string, init?: RequestInit) => Promise<Response>) | null;
    alertError: Mock;
};

export function setupBootstrapJournalRecoveryTests(io: RecoveryIo) {
    beforeAll(() =>
        warmModules(async () => {
            const seed = await StoreBackedServer.create({ lock: true });
            await recoveryBootServer(seed);
            seed.close();
            await import("../bootstrap");
            await import("../process/chatStatus.svelte");
            await import("../storage/journalRecovery");
        }),
    );

    beforeEach(async () => {
        browser = createBootPageEnvironment(io.alertError);
        locks = browser.locks;
        server = await StoreBackedServer.create({ lock: true });
        server.set("ui", "main", { ...server.record("ui", "main")!.data, didFirstSetup: true });
        server.set("modules", "main", []);
        server.set("plugins", "main", []);
        server.set("characters", "c", { chaId: "c", name: "Server character", desc: "Server description" });
        server.set("characterOrder", "main", ["c"]);
        transport = await recoveryBootServer(server);
        io.fetch = transport.fetch;
    });

    afterEach(async () => {
        releases.splice(0).forEach((release) => release());
        await browser.close();
        await Promise.all(otherJournals.splice(0).map((journal) => journal.close()));
        server?.releaseBatch?.();
        server?.releaseBatchResponse?.();
        await browser.restore();
        server?.close();
    });

    const boot = (page?: Awaited<ReturnType<typeof openPage>>) => browser.boot(page);

    async function reload() {
        const tab = sessionStorage.getItem("risu-journal-tab");
        const durable = await browser.page.journal.readOwn();
        await browser.close();
        expect(locks.held().filter((name) => name.startsWith("risu-journal-owner:"))).toEqual([]);
        vi.resetModules();
        server.requests.length = 0;
        const fresh = await openPage();
        expect(await fresh.journal.start()).toBe(true);
        expect(fresh.journal.tabId).toBe(tab);
        expect(await fresh.journal.readOwn()).toEqual(durable);
        const next = await boot(fresh);
        expect(next.journal.tabId).toBe(tab);
        return next;
    }

    return { boot, reload };
}
