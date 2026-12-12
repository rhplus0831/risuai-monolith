import { strFromU8, unzipSync } from "fflate";
import { expect, vi } from "vitest";
import type { MemoryEvent, StructuredMemoryFileRecords } from "../../../../shared/structuredMemory.ts";
import type { ChatRef } from "../../storage/chatStore.svelte";
import { authFetch } from "../../storage/serverAuth";
import { buildStructuredMemoryPackage } from "../structuredMemory.svelte";

export async function packageFiles(ref: ChatRef): Promise<Record<string, string>> {
    const result = await buildStructuredMemoryPackage(ref);
    expect(result.outcome).toBe("ok");
    if (result.outcome !== "ok") throw new Error(JSON.stringify(result));
    return Object.fromEntries(
        Object.entries(unzipSync(result.value.bytes)).map(([name, value]) => [name, strFromU8(value)]),
    );
}

/** One round per route. Stored events can be sparse, and their identity matters to the no-mutation checks. */
export async function packedMemory(
    {
        pages = [],
        events = [],
        threads = [],
        facts = [],
    }: Partial<Omit<StructuredMemoryFileRecords, "events">> & {
        events?: Pick<MemoryEvent, "id" | "title">[];
    },
    revision = "r",
) {
    const records = new Response();
    records.json = async () => ({ revision, pages, events, next: null });
    vi.mocked(authFetch)
        .mockResolvedValueOnce(records)
        .mockResolvedValueOnce(Response.json({ revision, threads, next: null }))
        .mockResolvedValueOnce(Response.json({ revision, facts, next: null }));
    return packageFiles({ chaId: "c", chatId: "k" });
}
