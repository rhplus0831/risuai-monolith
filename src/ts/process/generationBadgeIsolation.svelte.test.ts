import { flushSync } from "svelte";
import { describe, expect, it } from "vitest";
import { generationBadgeChatKeys, noteGenerationFrame, resetGenerationProgress } from "./generationProgress.svelte";

describe("generating badge telemetry isolation", () => {
    it("does not invalidate badge membership on 1s output token-count ticks while active jobs are unchanged", () => {
        resetGenerationProgress();
        let runs = 0;
        let lastKeys: string[] = [];
        const stop = $effect.root(() => {
            $effect(() => {
                runs += 1;
                lastKeys = [...generationBadgeChatKeys()];
            });
        });
        try {
            flushSync();
            expect(runs).toBe(1);
            expect(lastKeys).toEqual([]);

            noteGenerationFrame({
                state: "running",
                jobId: "j-telemetry",
                characterId: "c",
                chatId: "k",
                clientId: "tab-1",
                kind: "send",
                stage: "generating",
                startedAt: 1000,
                at: 1000,
                output: { tokens: 10, since: 1000, at: 1000 },
            });
            flushSync();
            expect(runs).toBe(2);
            expect(lastKeys).toEqual(["c\u0000k"]);

            for (let tick = 1; tick <= 5; tick++) {
                const now = 1000 + tick * 1000;
                noteGenerationFrame({
                    state: "running",
                    jobId: "j-telemetry",
                    characterId: "c",
                    chatId: "k",
                    clientId: "tab-1",
                    kind: "send",
                    stage: "generating",
                    startedAt: 1000,
                    at: now,
                    output: { tokens: 10 + tick * 20, since: 1000, at: now },
                });
                flushSync();
            }
            expect(runs).toBe(2);

            noteGenerationFrame({
                state: "ended",
                jobId: "j-telemetry",
                characterId: "c",
                chatId: "k",
            });
            flushSync();
            expect(runs).toBe(3);
            expect(lastKeys).toEqual([]);
        } finally {
            stop();
            resetGenerationProgress();
        }
    });
});
