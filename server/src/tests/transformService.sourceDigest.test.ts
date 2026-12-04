// @vitest-environment node
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TransformResponse } from "../../../shared/transform.ts";
import { createTransformService } from "../prompt/transform.ts";
import { harness, type Harness } from "./transformServiceHarness.ts";

let current: Harness | null = null;
const open = () => (current = harness());
beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date", "performance", "setTimeout", "clearTimeout"] });
});
afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    current?.dispose();
    current = null;
});
const signal = () => new AbortController().signal;
const keyOf = (response: TransformResponse) => {
    const result = response.results[0];
    if (!result.ok) throw new Error(result.error);
    return result.key;
};
const okText = (response: TransformResponse) =>
    response.results.map((result) => (result.ok ? `${result.id}=${result.text}` : `${result.id}!${result.error}`));

describe("message source digest cache probes", () => {
    it("answers message source digests with the source's same key or a full cached variant", async () => {
        const h = open();
        h.setHold(false);
        const service = createTransformService(h.deps);
        const source = "{{role}} 한글🙂\nprepared";
        const request = h.request("unused", {
            targets: ["user", "char"].map((chatRole) => ({
                id: chatRole,
                kind: "message",
                sourceId: "a",
                messageId: "m0",
                chatIndex: 0,
                source,
                cbsConditions: { chatRole },
            })),
        });
        try {
            const first = await service.transform(request, signal());
            expect(okText(first)).toEqual(["user=user 한글🙂\nprepared!", "char=char 한글🙂\nprepared!"]);
            const knownKey = keyOf(first);
            const stages = { ...h.counts };
            const probe = await service.transform(
                {
                    ...request,
                    targets: request.targets.map(({ source: _source, ...target }) => ({
                        ...target,
                        sourceDigest: createHash("sha256").update(source, "utf8").digest("hex"),
                        knownKey,
                    })),
                },
                signal(),
            );
            expect(probe).toEqual({
                results: [{ ...first.results[1], cached: true }],
                same: [{ id: "user", key: knownKey }],
            });
            expect(h.counts).toEqual(stages);
        } finally {
            await service.close();
        }
    });

    it("answers cold message digests only in needSource while a source-bearing sibling runs and resumes", async () => {
        const h = open();
        h.setHold(false);
        const service = createTransformService(h.deps);
        const digest = {
            id: "missing",
            kind: "message" as const,
            sourceId: "a",
            messageId: "m0",
            chatIndex: 0,
            sourceDigest: createHash("sha256").update("Xmissing", "utf8").digest("hex"),
            knownKey: "a".repeat(64),
        };
        const request = h.request("unused", { targets: [digest] });
        try {
            // Exercise both a cold load and the subsequent cache probe without uploading source.
            for (let attempt = 0; attempt < 2; attempt++) {
                expect(await service.transform(request, signal())).toEqual({
                    results: [],
                    needSource: [{ id: "missing" }],
                });
                expect(h.counts).toEqual({ lua: 0, regex: 0 });
                expect(service.stats()).toMatchObject({ cached: 0, snapshots: 0 });
            }
            const mixed = await service.transform(
                { ...request, handlers: "display-plugin", targets: [digest, h.request("fresh").targets[0]] },
                signal(),
            );
            expect(mixed).toEqual({
                results: [],
                needSource: [{ id: "missing" }],
                pending: [{ id: "fresh", text: "Xfresh" }],
                snapshotId: expect.any(String),
            });
            const resumed = await service.resume(
                { clientId: "tab", snapshotId: mixed.snapshotId!, texts: [{ id: "fresh", text: "Xfresh+plugin" }] },
                signal(),
            );
            expect(resumed).not.toHaveProperty("needSource");
            expect(okText(resumed)).toEqual(["fresh=Xfresh+plugin!"]);
            expect(h.counts).toEqual({ lua: 0, regex: 1 });
            expect(service.stats()).toMatchObject({ cached: 1, snapshots: 0 });
        } finally {
            await service.close();
        }
    });
});
