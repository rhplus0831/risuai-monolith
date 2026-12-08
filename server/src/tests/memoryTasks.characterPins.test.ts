// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
    analysis,
    beginAnalysis,
    contents,
    eventRecord,
    finishRecording,
    runRecord,
    structuredHarness,
    writerInput,
} from "./memoryTasksHarness.ts";

beforeEach(() => vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] }));
afterEach(() => vi.useRealTimers());

function pinnedMemory() {
    const t = structuredHarness({
        owner: {
            name: "Head name",
            firstMessage: "Greeting v2",
            structuredMemoryLanguage: "Korean",
            structuredMemoryInstructions: "Track the brass key.",
        },
    });
    const kind = t.kinds.get("characterVersions")!;
    t.store.put(
        kind,
        "v1",
        {
            id: "v1",
            characterId: "c",
            label: "v1",
            createdAt: 1,
            card: { name: "Name v1", firstMessage: "Greeting v1", desc: "Description v1" },
        },
        null,
    );
    t.updateOwner((owner) => ({
        ...owner,
        versions: [{ id: "v1", label: "v1", characterVersion: "1", createdAt: 1 }],
    }));
    t.write("k1", [{ op: "meta", set: { characterVersionId: "v1" } }]);
    return { ...t, versionKind: kind };
}

it("records with the pinned card and head memory settings, then commits after the head greeting changes", async () => {
    const t = pinnedMemory();
    const { request, terminal } = await beginAnalysis(t);
    const prompt = JSON.stringify(request.body.messages);
    expect(prompt).toContain("Greeting v1");
    expect(prompt).toContain("Name v1");
    expect(prompt).not.toContain("Greeting v2");
    expect(prompt).not.toContain("Head name");
    expect(prompt).toContain("Korean");
    expect(prompt).toContain("Track the brass key.");
    t.updateOwner((owner) => ({ ...owner, firstMessage: "Greeting v3" }));
    request.answer(
        JSON.stringify(analysis({ title: "Pinned encounter", summary: "The traveler kept the brass key." })),
    );
    await finishRecording(t, terminal);
    expect(eventRecord(t)).toMatchObject({
        title: "Pinned encounter",
        summary: "The traveler kept the brass key.",
        status: "active",
    });
    expect(runRecord(t).result).toBe("recorded");
});

it("writes no Structured Memory when a retained input's pinned snapshot is gone before admission", async () => {
    const t = pinnedMemory();
    const input = writerInput(t, "m3");
    const before = contents(t);
    t.store.delete(t.versionKind, "v1", t.store.revisionOf(t.versionKind, "v1")!);
    const terminal = t.nextTerminal("k1");
    t.service.handOff(input);
    const ended = await Promise.race([
        terminal,
        t.provider.request(0).then(() => {
            throw new Error("A missing snapshot reached the memory provider");
        }),
    ]);
    expect(["failed", "skipped"]).toContain(ended.status.state);
    await t.service.drain();
    expect(contents(t)).toEqual(before);
    expect(t.provider.requests).toEqual([]);
});
