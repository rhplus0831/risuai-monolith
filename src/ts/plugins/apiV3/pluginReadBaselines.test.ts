import { afterEach, expect, it, vi } from "vitest";
import * as sizing from "../../storage/utf8ByteLength";
import {
    capturePluginRead,
    consumePluginRead,
    openPluginReads,
    pluginReadAvailable,
    rememberPluginRead,
    revokePluginReads,
    type PluginReadBaseline,
} from "./pluginReadBaselines";

const instances: object[] = [];
function instance() {
    const owner = {};
    instances.push(owner);
    openPluginReads(owner);
    return owner;
}

function baseline(owner: object): PluginReadBaseline {
    return {
        instance: owner,
        kind: "character",
        resourceId: "c",
        chaId: "c",
        epoch: "epoch",
        owner: "character-lifetime",
        snapshot: { name: "Read name", nested: { note: "Read note" } },
        summaries: false,
        membershipVersion: 1,
        order: ["k"],
        chatTokens: { k: "chat-read" },
    };
}

// Control the byte charge, as hostApiChats does, without allocating multi-megabyte fixtures.
const MiB = 1024 * 1024;

afterEach(() => {
    for (const owner of instances.splice(0)) revokePluginReads(owner);
    vi.restoreAllMocks();
});

it("charges exact UTF-8 bytes without allocating a second copy of the snapshot", () => {
    const read = { ...baseline(instance()), snapshot: { text: "hello é서울😀" } };
    const { instance: owner, ...data } = read;
    const expected = new TextEncoder().encode(JSON.stringify(data)).length;
    const encode = vi.spyOn(TextEncoder.prototype, "encode");
    const measure = vi.spyOn(sizing, "utf8ByteLength");
    const token = rememberPluginRead(read);
    expect(encode).not.toHaveBeenCalled();
    expect(measure).toHaveReturnedWith(expected);
    expect(capturePluginRead(owner, token)?.baseline.snapshot).toEqual(read.snapshot);
});

it("returns one frozen baseline for every capture of a token and shares consumption across captures", () => {
    const owner = instance();
    const token = rememberPluginRead(baseline(owner));

    const first = capturePluginRead(owner, token)!;
    expect(first).toBeDefined();
    expect(Object.isFrozen(first)).toBe(true);
    expect(Object.isFrozen(first.baseline)).toBe(true);
    expect(Object.isFrozen(first.baseline.snapshot.nested)).toBe(true);
    expect(Object.isFrozen(first.baseline.order)).toBe(true);
    expect(Object.isFrozen(first.baseline.chatTokens)).toBe(true);
    const second = capturePluginRead(owner, token)!;
    expect(second).toBe(first);

    consumePluginRead(first);
    expect(pluginReadAvailable(owner, second)).toBe(false);
    expect(capturePluginRead(owner, token)).toBeUndefined();
});

it("rejects foreign reads and revokes captured and uncaptured reads, releasing both byte charges", () => {
    const owner = instance();
    const other = instance();
    vi.spyOn(sizing, "utf8ByteLength")
        .mockReturnValueOnce(MiB)
        .mockReturnValueOnce(15 * MiB)
        .mockReturnValueOnce(15 * MiB)
        .mockReturnValueOnce(17 * MiB);
    const survivor = rememberPluginRead(baseline(other));
    const capturedToken = rememberPluginRead(baseline(owner));
    const uncapturedToken = rememberPluginRead(baseline(owner));
    const captured = capturePluginRead(owner, capturedToken)!;
    expect(captured).toBeDefined();
    expect(capturePluginRead(other, capturedToken)).toBeUndefined();
    expect(capturePluginRead(other, uncapturedToken)).toBeUndefined();
    expect(pluginReadAvailable(other, captured)).toBe(false);

    revokePluginReads(owner);
    expect(capturePluginRead(owner, capturedToken)).toBeUndefined();
    expect(capturePluginRead(owner, uncapturedToken)).toBeUndefined();
    expect(pluginReadAvailable(owner, captured)).toBe(false);
    const newest = rememberPluginRead(baseline(other));
    // Keeping either revoked 15 MiB read would evict the other instance's oldest read here.
    expect(capturePluginRead(other, survivor)).toBeDefined();
    expect(capturePluginRead(other, newest)).toBeDefined();
});

it("keeps FIFO eviction across captures and gives oversized reads no authority", () => {
    const owner = instance();
    const other = instance();
    const size = vi.spyOn(sizing, "utf8ByteLength").mockReturnValue(10 * MiB);
    const oldest = rememberPluginRead(baseline(owner));
    const second = rememberPluginRead(baseline(other));
    const third = rememberPluginRead(baseline(owner));
    expect(capturePluginRead(owner, oldest)).toBeDefined();
    const fourth = rememberPluginRead(baseline(other));

    expect(capturePluginRead(owner, oldest)).toBeUndefined();
    expect(capturePluginRead(other, second)).toBeDefined();
    expect(capturePluginRead(owner, third)).toBeDefined();
    expect(capturePluginRead(other, fourth)).toBeDefined();

    size.mockReturnValueOnce(32 * MiB + 1);
    const oversized = rememberPluginRead(baseline(owner));
    expect(oversized).toEqual(expect.any(String));
    expect(oversized.length).toBeGreaterThan(0);
    expect(capturePluginRead(owner, oversized)).toBeUndefined();
    expect(capturePluginRead(other, second)).toBeDefined();
    expect(capturePluginRead(owner, third)).toBeDefined();
    expect(capturePluginRead(other, fourth)).toBeDefined();
});
