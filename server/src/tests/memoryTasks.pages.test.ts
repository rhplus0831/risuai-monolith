// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OpenAIChat } from "../../../shared/openai.ts";
import {
    CHARACTER_SECTION_SLOTS,
    MEMORY_SECTION_BUDGETS,
    type MemoryPage,
    normalizeStructuredMemorySettings,
    STRUCTURED_MEMORY_LIMITS as LIMITS,
} from "../../../shared/structuredMemory.ts";
import { defaultPrompts } from "../prompt/memory/structured/prompts.ts";
import { revertChange } from "../prompt/memory/structured/pages.ts";
import { readMemoryRecords } from "../prompt/memory/structured/step.ts";
import { reconcileMessageChanges } from "../prompt/memory/structured/reconcile.ts";
import { retrieveLanes } from "../prompt/memory/structured/retrieve.ts";
import { messageSourceHash } from "../data/memoryStore.ts";
import { createMemoryTaskHost } from "../prompt/memory/memoryTaskHost.ts";
import { memoryRecords, writeMemory } from "./memoryFixtures.ts";
import {
    CHAT_ADDITIONAL,
    turns,
    m,
    cleanups,
    handOff,
    structuredHarness,
    writerInput,
    stageConnections,
    event,
    contents,
    analysis,
    runRecord,
    eventRecord,
    beginAnalysis,
    pageRecords,
    nextPatch,
    finishRecording,
    recordOnly,
    beginPagePatch,
} from "./memoryTasksHarness.ts";

// Structured Memory page candidates, patches, compaction, and scene edits.

describe("structured memory tasks", () => {
    beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
    afterEach(() => vi.useRealTimers());

    it("records the event with only an analysis request when every character slot is locked", async () => {
        const t = structuredHarness();
        const page = memoryRecords(["cara"], "Cara").pages[0];
        page.type = "character";
        page.sections = CHARACTER_SECTION_SLOTS.map((heading) => ({
            ...page.sections[0],
            heading,
            body: `Kept ${heading}`,
            locked: true,
        }));
        writeMemory(t.store, "c", "k1", { pages: [page] });
        const candidate = { targetId: page.id, reason: "New facts", confidence: 1 };
        const draft = analysis();

        await recordOnly(t, { ...draft, pageCandidates: [candidate] });

        expect(t.provider.requests).toHaveLength(1);
        expect(contents(t).events).toHaveLength(1);
        const recorded = eventRecord(t);
        expect(recorded).toMatchObject({ ...draft, status: "active", writerRun: runRecord(t).id });
        expect(recorded.sources.map(({ messageId }) => messageId)).toEqual(["m1", "m2"]);
        expect(runRecord(t)).toMatchObject({
            result: "recorded",
            receipt: {
                state: "recorded",
                refused: [{ candidate, refusal: "allLocked" }],
            },
        });
        expect(t.store.memory.readRecord("c", "k1", "pages", page.id)!.data).toEqual(page);
    });

    it.each([
        { storedLength: 4000, answerLength: 1520, limit: 4000 },
        { storedLength: 4000, answerLength: 4200, limit: 4000 },
        { storedLength: 500, answerLength: 1000, limit: 600 },
    ])(
        "shows the whole $storedLength-character scene field and admits a $answerLength-character rewrite up to $limit with clipping warnings",
        async ({ storedLength, answerLength, limit }) => {
            const t = structuredHarness();
            const stored = "S".repeat(storedLength);
            const answered = "R".repeat(answerLength);
            const scene: MemoryPage = {
                ...memoryRecords(["scene"], "Scene").pages[0],
                type: "scene",
                contextMode: "always",
                participants: [],
                sections: [
                    { heading: "state", body: stored, provenance: [], sources: [], locked: false, updatedAt: 1 },
                ],
            };
            writeMemory(t.store, "c", "k1", { pages: [scene] });
            const { request, terminal } = await beginAnalysis(t, {
                ...writerInput(t, "m3"),
                maxContext: 20000,
                maxResponse: 2000,
            });
            const prompt = t.provider.asked(request);
            expect
                .soft(prompt.split("Scene:\n")[1].split("\n\nOpen threads:")[0])
                .toBe(
                    `Scene field limits in characters: place 600, time 600, state ${limit}. A longer existing field may stay that long.\nstate: ${stored}`,
                );
            request.answer(
                JSON.stringify({
                    ...analysis(),
                    scene: { participants: [], place: "", time: "", state: answered },
                }),
            );
            await finishRecording(t, terminal);
            const expected = answered.slice(0, limit);
            expect.soft(pageRecords(t).find(({ id }) => id === "scene")!.sections[0].body).toBe(expected);
            expect.soft(runRecord(t).analysis!.scene!.state).toBe(expected);
            expect(runRecord(t).receipt!.warnings).toEqual(
                answerLength > limit
                    ? [
                          {
                              kind: "sceneClipped",
                              pageId: "scene",
                              heading: "state",
                              detail: `scene.state: ${answerLength} → ${limit}`,
                          },
                      ]
                    : [],
            );
        },
    );

    it.each([
        { mode: "all", kinds: [], highlighted: true },
        { mode: "important", kinds: ["contradiction"], highlighted: false },
    ])("stores page creation highlights for $mode with kinds $kinds", async ({ mode, kinds, highlighted }) => {
        const t = structuredHarness({
            hypaSettings: { structured: { cadence: "everyTurn", highlightMode: mode, highlightKinds: kinds } },
        });
        await recordOnly(t, {
            ...analysis(),
            scene: { place: "Harbor", time: "Dawn", state: "Arriving", participants: [] },
        });
        const scene = pageRecords(t).find(({ type }) => type === "scene")!;
        const pages = runRecord(t).receipt!.pages;
        const created = pages.find(({ pageId }) => pageId === scene.id)!;
        // Creating the scene and filling its sections in one commit must retain the page's highlight.
        expect(created).toMatchObject({ pageId: scene.id, created: true });
        expect(created.sections.length).toBeGreaterThan(0);
        if (highlighted) expect(created).toHaveProperty("highlighted", "create");
        else expect(created).not.toHaveProperty("highlighted");
        expect(t.chat("k1")!.message.find(({ chatId }) => chatId === "m2")!.generationInfo!.memory!.pages).toEqual(
            pages,
        );
    });

    it("compacts a replacement of a personal correction and highlights it even when highlights are off", async () => {
        const t = structuredHarness({
            hypaSettings: { structured: { cadence: "everyTurn", highlightMode: "none", highlightKinds: [] } },
        });
        const page = memoryRecords(["corrected"], "My correction").pages[0];
        page.sections[0] = { ...page.sections[0], heading: "overview", userCorrected: true };
        const { terminal, patchRequest } = await beginPagePatch(t, [page]);
        expect(t.provider.asked(patchRequest)).toContain('"userCorrected":true');
        expect(t.provider.asked(patchRequest)).toContain("change it only when the event contradicts them");
        const body = "x".repeat(MEMORY_SECTION_BUDGETS.location + 1);
        patchRequest.answer(
            JSON.stringify({
                patches: [
                    {
                        pageId: page.id,
                        heading: "overview",
                        op: "upsert",
                        body,
                        conflict: "contradiction",
                        confidence: 1,
                    },
                ],
            }),
        );
        const compact = await nextPatch(t, patchRequest.index + 1, terminal);
        compact.answer(JSON.stringify({ body: "New concise fact" }));
        await finishRecording(t, terminal);
        const saved = pageRecords(t).find(({ id }) => id === page.id)!;
        expect(saved.sections[0].body).toBe("New concise fact");
        expect(saved.sections[0].userCorrected).toBeUndefined();
        expect(saved.history.map(({ kind, highlighted }) => ({ kind, highlighted }))).toEqual([
            { kind: "contradiction", highlighted: true },
            { kind: "compact", highlighted: false },
        ]);
        expect(saved.history[0].before).toMatchObject({ body: "My correction", userCorrected: true });
        expect(runRecord(t).receipt!.pages.find(({ pageId }) => pageId === page.id)!.sections[0].highlighted).toBe(
            "contradiction",
        );
    });

    it.each([false, true])(
        "rebuilds analysis after a scene revert and keeps it reverted with fine-tuning %s",
        async (fineTuning) => {
            const frames = defaultPrompts();
            const t = structuredHarness({
                hypaSettings: {
                    structured: {
                        cadence: "everyTurn",
                        fineTuning,
                        analysisPrompt: frames.analysis.frame,
                        patchPrompt: frames.patch.frame,
                    },
                },
            });
            t.write("k1", [
                {
                    op: "append",
                    anchor: { end: true },
                    messages: [m("m8", "Fourth reply", "char"), m("m9", "Confirm fourth reply", "user")],
                },
            ]);
            await recordOnly(t, {
                ...analysis(),
                scene: { place: "Harbor", time: "Dawn", state: "Waiting", participants: [] },
            });
            const scene = pageRecords(t).find(({ type }) => type === "scene")!;
            const failed = await beginAnalysis(t, writerInput(t, "m5"));
            expect(t.provider.asked(failed.request)).toContain("place: Harbor");
            failed.request.fail("Temporary failure");
            expect((await failed.terminal).status.state).toBe("failed");
            await t.service.drain();
            const undone = revertChange(scene, scene.history.find(({ heading }) => heading === "place")!.id, {
                now: t.clock.now,
                newId: () => "scene-revert",
            })!;
            writeMemory(t.store, "c", "k1", { pages: [undone.page] });
            expect(
                pageRecords(t)
                    .find(({ id }) => id === scene.id)!
                    .sections.some(({ heading }) => heading === "place"),
            ).toBe(false);
            const retry = await beginAnalysis(t, writerInput(t, "m5"));
            expect(retry.request.rawBody).not.toBe(failed.request.rawBody);
            expect(t.provider.asked(retry.request)).toContain("taken back from place: Harbor");
            retry.request.answer(
                JSON.stringify({
                    ...analysis(),
                    scene: { place: "Harbor", time: "Dawn", state: "Waiting", participants: [] },
                }),
            );
            await finishRecording(t, retry.terminal);
            const kept = pageRecords(t).find(({ id }) => id === scene.id)!;
            expect(kept.sections.some(({ heading }) => heading === "place")).toBe(false);
            expect(kept.history).toEqual(undone.page.history);
            expect(runRecord(t).receipt!.warnings).toContainEqual(
                expect.objectContaining({ kind: "revertedScene", pageId: scene.id, heading: "place" }),
            );
            await recordOnly(
                t,
                { ...analysis(), scene: { place: "Inn", time: "Dawn", state: "Waiting", participants: [] } },
                writerInput(t, "m7"),
            );
            expect(
                pageRecords(t)
                    .find(({ id }) => id === scene.id)!
                    .sections.find(({ heading }) => heading === "place")!.body,
            ).toBe("Inn");
            await recordOnly(
                t,
                { ...analysis(), scene: { place: "Harbor", time: "Dawn", state: "Waiting", participants: [] } },
                writerInput(t, "m9"),
            );
            expect(
                pageRecords(t)
                    .find(({ id }) => id === scene.id)!
                    .sections.find(({ heading }) => heading === "place")!.body,
            ).toBe("Harbor");
            expect(runRecord(t).receipt!.warnings.some(({ kind }) => kind === "revertedScene")).toBe(false);
        },
    );

    it.each([
        { mode: "single", stages: { patch: "", compact: "compact" } },
        { mode: "patch only", stages: { patch: "patch", compact: "" } },
        { mode: "batch", stages: { patch: "", compact: "compact" } },
        { mode: "fallback", stages: { patch: "patch", compact: "compact" } },
        { mode: "inherited", stages: { patch: "", compact: "", chapter: "chapter", review: "plugin" } },
    ])("routes $mode compaction and stores the models that answered", async ({ mode, stages }) => {
        const t = structuredHarness();
        stageConnections(t, stages);
        const page = memoryRecords(["harbor"], "Harbor").pages[0];
        const headings = mode === "batch" || mode === "fallback" ? ["overview", "currentState"] : ["overview"];
        page.sections[0].heading = "overview";
        const { request, terminal, patchRequest } = await beginPagePatch(t, [page]);
        expect(request.body.model).toBe("chat-model");
        expect(patchRequest.body.model).toBe(stages.patch ? "patch-model" : "chat-model");
        patchRequest.answer(
            JSON.stringify({
                patches: headings.map((heading) => ({
                    pageId: page.id,
                    heading,
                    op: "upsert",
                    body: "x".repeat(1201),
                })),
            }),
        );
        const compact = await nextPatch(t, patchRequest.index + 1, terminal);
        expect(compact.body.model).toBe(stages.compact ? "compact-model" : "chat-model");
        compact.answer(
            mode === "fallback"
                ? "unreadable"
                : JSON.stringify(
                      headings.length === 1
                          ? { body: "Short" }
                          : { compactions: headings.map((heading) => ({ pageId: page.id, heading, body: "Short" })) },
                  ),
        );
        if (mode === "fallback") {
            for (let index = 0; index < headings.length; index++) {
                const single = await nextPatch(t, compact.index + 1 + index, terminal);
                expect(single.body.model).toBe("compact-model");
                single.answer('{"body":"Short"}');
            }
        }
        await finishRecording(t, terminal);
        const run = runRecord(t);
        expect(run).toMatchObject({
            result: "recorded",
            model: stages.compact ? "reported-compact" : "reported-chat",
            receipt: { model: stages.compact ? "reported-compact" : "reported-chat" },
        });
        if (mode === "inherited") expect(run).not.toHaveProperty("stageModels");
        else
            expect(run.stageModels).toEqual({
                analysis: "reported-chat",
                patch: stages.patch ? "reported-patch" : "reported-chat",
                compact: stages.compact ? "reported-compact" : "reported-chat",
            });
        expect(pageRecords(t)[0].sections.map(({ heading, body }) => ({ heading, body }))).toEqual(
            headings.map((heading) => ({ heading, body: "Short" })),
        );
    });

    it.each(["patch", "compact"] as const)(
        "keeps the deleted %s connection's failure without falling back",
        async (stage) => {
            const t = structuredHarness();
            stageConnections(t, { [stage]: "deleted" });
            const page = memoryRecords(["harbor"], "Harbor").pages[0];
            page.sections[0].heading = "overview";
            writeMemory(t.store, "c", "k1", { pages: [page] });
            const { request, terminal } = await beginAnalysis(t);
            request.answer(
                JSON.stringify({
                    ...analysis(),
                    pageCandidates: [{ targetId: page.id, reason: "Arrival", confidence: 1 }],
                }),
            );
            if (stage === "compact") {
                const patch = await nextPatch(t, 1, terminal);
                patch.answer(
                    JSON.stringify({
                        patches: [{ pageId: page.id, heading: "overview", op: "upsert", body: "x".repeat(1201) }],
                    }),
                );
                await finishRecording(t, terminal);
                expect(runRecord(t).receipt!.warnings).toContainEqual({
                    kind: "compactionFailed",
                    pageId: page.id,
                    heading: "overview",
                    detail: "Harbor: overview",
                });
                expect(pageRecords(t)[0].sections[0].body).toBe("x".repeat(1201));
            } else {
                const ended = await Promise.race([
                    terminal,
                    t.provider.request(1).then(() => {
                        throw new Error("Deleted patch connection fell back");
                    }),
                ]);
                expect(ended.status.state).toBe("failed");
                await t.service.drain();
                expect(runRecord(t)).toMatchObject({ result: "failed", receipt: { reason: "patchFailed" } });
                expect(contents(t).events).toEqual([]);
            }
            expect(t.provider.requests).toHaveLength(stage === "patch" ? 1 : 2);
        },
    );

    it.each(["analysis", "patch"] as const)(
        "names the setting to raise when a token limit cut the %s answer off, and records a complete answer whatever its end",
        async (stage) => {
            const t = structuredHarness();
            const page = memoryRecords(["harbor"], "Harbor").pages[0];
            page.sections[0].heading = "overview";
            writeMemory(t.store, "c", "k1", { pages: [page] });
            const answers = {
                analysis: JSON.stringify({
                    ...analysis(),
                    pageCandidates: [{ targetId: page.id, reason: "Arrival", confidence: 1 }],
                }),
                patch: JSON.stringify({
                    patches: [{ pageId: page.id, heading: "overview", op: "upsert", body: "The gate opened." }],
                }),
            };
            const cut = answers[stage].slice(0, -10);
            const { request, terminal } = await beginAnalysis(t);
            if (stage === "analysis") {
                request.answer(cut, "length");
            } else {
                request.answer(answers.analysis);
                (await nextPatch(t, 1, terminal)).answer(cut, "length");
            }
            const error =
                'The model\'s answer was cut off at the output limit, so it was not used. Raise "Max Response Size" in the prompt preset.';
            expect((await terminal).status).toMatchObject({ state: "failed", error });
            await t.service.drain();
            expect(runRecord(t)).toMatchObject({
                result: "failed",
                error,
                answer: cut,
                receipt: { state: "failed", reason: "cutOff" },
            });
            expect(contents(t).events).toEqual([]);
            const before = t.provider.requests.length;

            const retry = await beginAnalysis(t);
            retry.request.answer(answers[stage], "length");
            if (stage === "analysis") {
                (await nextPatch(t, before + 1, retry.terminal)).answer(answers.patch, "length");
            }
            await finishRecording(t, retry.terminal);
            expect(contents(t).events).toHaveLength(1);
            expect(pageRecords(t)[0].sections[0].body).toContain("The gate opened.");
        },
    );

    it.each(["patch", "compact"] as const)(
        "skips a Plugin %s recording but lets HypaV3 use the chat connection",
        async (stage) => {
            const t = structuredHarness();
            stageConnections(t, { [stage]: "plugin" });
            const terminal = t.nextTerminal("k1");
            t.service.handOff(writerInput(t));
            const ended = await Promise.race([
                terminal,
                t.provider.request(0).then(() => {
                    throw new Error("Plugin recording reached the provider");
                }),
            ]);
            expect(ended.status).toMatchObject({ state: "skipped", reason: "pluginModel" });
            await t.service.drain();
            expect(contents(t).runs).toEqual([]);
            t.write("k1", [{ op: "meta", set: { memoryMode: "hypaV3" } }]);
            const hypaEnd = t.nextTerminal("k1");
            handOff(t, "k1", { entries: 2 });
            const summary = await nextPatch(t, 0, hypaEnd);
            expect(summary.body.model).toBe("chat-model");
            summary.answer("The crew arrived.");
            expect((await hypaEnd).status).toMatchObject({ state: "done" });
            await t.service.drain();
            expect(t.summaries("k1")).toEqual(["The crew arrived."]);
        },
    );

    it("compacts overflowing sections in ordered calls bounded by 4,000 body characters", async () => {
        const t = structuredHarness();
        const page = { ...memoryRecords(["harbor"], "Harbor").pages[0], type: "note" as const };
        const targets = [
            { heading: "Gate", body: "g".repeat(2000), shorter: "Open gate" },
            { heading: "Hearth", body: "h".repeat(2000), shorter: "Lit hearth" },
            { heading: "Berth", body: "b".repeat(MEMORY_SECTION_BUDGETS.note + 1), shorter: "Empty berth" },
            { heading: "Watch", body: "w".repeat(MEMORY_SECTION_BUDGETS.note + 1), shorter: "Watch posted" },
        ];
        const { terminal, patchRequest } = await beginPagePatch(t, [page]);
        patchRequest.answer(
            JSON.stringify({
                patches: targets.map(({ heading, body }) => ({ pageId: page.id, heading, op: "upsert", body })),
            }),
        );
        for (const [index, chunk] of [
            [targets[0], targets[1]],
            [targets[2], targets[3]],
        ].entries()) {
            const request = await nextPatch(t, patchRequest.index + 1 + index, terminal);
            const shown = request.body.messages.find((message: OpenAIChat) => message.role === "user").content;
            expect(
                shown
                    .split("\n")
                    .slice(1)
                    .map((line: string) => {
                        const { pageId, heading, body } = JSON.parse(line);
                        return { pageId, heading, body };
                    }),
            ).toEqual(chunk.map(({ heading, body }) => ({ pageId: page.id, heading, body })));
            request.answer(
                JSON.stringify({
                    compactions: chunk.map(({ heading, shorter }) => ({ pageId: page.id, heading, body: shorter })),
                }),
            );
        }
        await finishRecording(t, terminal);
        expect(t.provider.requests).toHaveLength(4);
        const saved = t.store.memory.readRecord("c", "k1", "pages", page.id)!.data;
        expect(saved.sections.map(({ heading, body }) => ({ heading, body }))).toEqual(
            targets.map(({ heading, shorter }) => ({ heading, body: shorter })),
        );
        expect(runRecord(t)).toMatchObject({ result: "recorded", eventId: eventRecord(t).id });
    });

    it("retries an unreadable batch singly and records the fallback outcomes and every call's tokens", async () => {
        const t = structuredHarness();
        const page = memoryRecords(["harbor"], "Harbor").pages[0];
        page.sections[0].heading = "overview";
        const body = "x".repeat(1201);
        const headings = ["overview", "currentState"];
        const { terminal, patchRequest, analysisAnswer } = await beginPagePatch(t, [page]);
        const patchAnswer = JSON.stringify({
            patches: headings.map((heading) => ({ pageId: page.id, heading, op: "upsert", body })),
        });
        patchRequest.answer(patchAnswer);
        const batch = await nextPatch(t, patchRequest.index + 1, terminal);
        expect(t.provider.asked(batch)).toContain("Make each listed section shorter");
        const batchAnswer = '{"body":"No compactions list"}';
        batch.answer(batchAnswer);
        const answers = [JSON.stringify({ body: "Short" }), JSON.stringify({ body })];
        for (const [index, heading] of headings.entries()) {
            const single = await nextPatch(t, batch.index + 1 + index, terminal);
            expect(t.provider.asked(single)).toContain("Make one section of a page shorter");
            expect(single.body.messages.find((message: OpenAIChat) => message.role === "user").content).toBe(
                `Page:\n${JSON.stringify({ type: "location", title: "Harbor", heading })}\n\nSection:\n${body}`,
            );
            single.answer(answers[index]);
        }
        await finishRecording(t, terminal);
        expect(t.provider.requests).toHaveLength(5);
        const inputTokens = t.provider.requests.reduce(
            (sum, request) =>
                sum +
                request.body.messages.reduce(
                    (count: number, message: OpenAIChat) => count + message.content.length + CHAT_ADDITIONAL,
                    0,
                ),
            0,
        );
        const outputTokens = [analysisAnswer, patchAnswer, batchAnswer, ...answers].reduce(
            (sum, text) => sum + text.length,
            0,
        );
        const run = runRecord(t);
        expect(run).toMatchObject({
            result: "recorded",
            eventId: eventRecord(t).id,
            inputTokens,
            outputTokens,
            receipt: { state: "recorded", inputTokens, outputTokens },
        });
        expect(eventRecord(t).summary).toBe(analysis().summary);
        expect(
            t.store.memory
                .readRecord("c", "k1", "pages", page.id)!
                .data.sections.map(({ heading, body }) => ({ heading, body })),
        ).toEqual([
            { heading: "overview", body: "Short" },
            { heading: "currentState", body },
        ]);
        expect(run.receipt!.warnings).toHaveLength(2);
        expect(run.receipt!.warnings).toEqual(
            expect.arrayContaining([
                { kind: "compacted", pageId: page.id, heading: "overview", detail: "Harbor: overview (1201 → 5)" },
                {
                    kind: "compactionNotSmaller",
                    pageId: page.id,
                    heading: "currentState",
                    detail: "Harbor: currentState",
                },
            ]),
        );
    });

    it("records after a returned batch failure with one warning per target and no further call", async () => {
        const t = structuredHarness();
        const page = memoryRecords(["harbor"], "Harbor").pages[0];
        page.sections[0].heading = "overview";
        const headings = ["overview", "currentState"];
        const body = "x".repeat(1201);
        const { terminal, patchRequest } = await beginPagePatch(t, [page]);
        patchRequest.answer(
            JSON.stringify({
                patches: headings.map((heading) => ({ pageId: page.id, heading, op: "upsert", body })),
            }),
        );
        const request = await nextPatch(t, patchRequest.index + 1, terminal);
        expect(t.provider.asked(request)).toContain("Make each listed section shorter");
        request.fail("Compaction provider failed");
        await finishRecording(t, terminal);
        expect(t.provider.requests).toHaveLength(3);
        expect(eventRecord(t).summary).toBe(analysis().summary);
        expect(
            t.store.memory
                .readRecord("c", "k1", "pages", page.id)!
                .data.sections.map(({ heading, body }) => ({ heading, body })),
        ).toEqual(headings.map((heading) => ({ heading, body })));
        expect(runRecord(t)).toMatchObject({
            result: "recorded",
            eventId: eventRecord(t).id,
            receipt: {
                state: "recorded",
                warnings: headings.map((heading) => ({
                    kind: "compactionFailed",
                    pageId: page.id,
                    heading,
                    detail: `Harbor: ${heading}`,
                })),
            },
        });
    });

    it("drops a concurrently locked batch section while applying the other page's compaction", async () => {
        const t = structuredHarness();
        const harbor = memoryRecords(["harbor"], "Harbor").pages[0];
        harbor.sections[0].heading = "overview";
        const pier = memoryRecords(["pier"], "Pier").pages[0];
        pier.sections[0].heading = "overview";
        const body = "x".repeat(1201);
        const { terminal, patchRequest } = await beginPagePatch(t, [harbor, pier]);
        patchRequest.answer(
            JSON.stringify({
                patches: [harbor, pier].map(({ id }) => ({ pageId: id, heading: "overview", op: "upsert", body })),
            }),
        );
        const request = await nextPatch(t, patchRequest.index + 1, terminal);
        expect(t.provider.asked(request)).toContain("Make each listed section shorter");
        harbor.sections[0].locked = true;
        writeMemory(t.store, "c", "k1", { pages: [harbor] });
        request.answer(
            JSON.stringify({
                compactions: [harbor, pier].map(({ id }) => ({ pageId: id, heading: "overview", body: "Short" })),
            }),
        );
        await finishRecording(t, terminal);
        expect(t.provider.requests).toHaveLength(3);
        expect(t.store.memory.readRecord("c", "k1", "pages", harbor.id)!.data).toEqual(harbor);
        expect(t.store.memory.readRecord("c", "k1", "pages", pier.id)!.data.sections[0].body).toBe("Short");
        const run = runRecord(t);
        expect(run).toMatchObject({ result: "recorded", eventId: eventRecord(t).id, receipt: { state: "recorded" } });
        expect(run.receipt!.warnings).toEqual([
            { kind: "lockedSection", pageId: harbor.id, heading: "overview", detail: "Harbor: overview" },
            { kind: "compactionStale", pageId: harbor.id, heading: "overview", detail: "Harbor: overview" },
            { kind: "compacted", pageId: pier.id, heading: "overview", detail: "Pier: overview (1201 → 5)" },
        ]);
    });

    it("rejects new delta patches but preserves a recorded delta when settling the next run", async () => {
        const t = structuredHarness();
        const page = memoryRecords(["cara"], "Cara").pages[0];
        page.type = "character";
        page.entries = [
            {
                id: "e-mira",
                slot: "condition",
                label: "Mira",
                text: "sister",
                locked: false,
                updatedAt: 1,
                provenance: [],
                sources: [],
            },
            {
                id: "e-oren",
                slot: "condition",
                label: "Oren",
                text: "friend",
                locked: false,
                updatedAt: 1,
                provenance: [],
                sources: [],
            },
        ];
        const delta = {
            pageId: "cara",
            heading: "condition",
            op: "delta" as const,
            delta: { replace: [{ match: "- Oren:", line: "- Oren: ally" }], add: ["- Lin: guide"] },
        };
        const historical = {
            ...memoryRecords(["earlier"]).runs[0],
            patches: [{ ...delta, delta: { add: ["- Oren: friend"] } }],
        };
        writeMemory(t.store, "c", "k1", { runs: [historical] });
        const { terminal, patchRequest } = await beginPagePatch(t, [page]);
        patchRequest.answer(JSON.stringify({ patches: [delta] }));
        await finishRecording(t, terminal);
        expect(runRecord(t)).toMatchObject({
            result: "recorded",
            patches: [],
            receipt: { warnings: [{ kind: "malformed", detail: "patches: 1" }] },
        });
        expect(pageRecords(t).find(({ id }) => id === "cara")!.entries).toEqual(page.entries);
        expect(t.store.memory.readRecord("c", "k1", "runs", historical.id)?.data.patches).toEqual(historical.patches);
    });

    it("records per-target relationships with custom soft/hard caps, zero compaction, labels, and vector warming", async () => {
        const t = structuredHarness({
            hypaSettings: {
                structured: {
                    relationshipStandingSoftChars: 90,
                    relationshipStandingHardChars: 140,
                },
            },
        });
        const [cara] = memoryRecords(["cara"], "Cara").pages;
        cara.type = "character";
        cara.sections = [{ ...cara.sections[0], heading: "identity", body: "Cara is a courier." }];
        cara.relationships = [
            {
                id: "rel-oren",
                target: { kind: "name", name: "Oren" },
                standing: "Harbor informant.",
                locked: false,
                updatedAt: 1,
                provenance: ["e0"],
                sources: [],
            },
        ];
        const [mira] = memoryRecords(["mira"], "Mira").pages;
        mira.type = "character";
        mira.sections = [{ ...mira.sections[0], heading: "identity", body: "Mira is a navigator." }];
        const { terminal, patchRequest } = await beginPagePatch(t, [cara, mira]);
        const promptText = JSON.stringify(patchRequest.body);
        expect(promptText).toContain("in at most 90 characters");
        expect(promptText).not.toContain("Harbor informant.");

        // One valid relationship + one sibling section + one oversized relationship above 140-char hard cap.
        patchRequest.answer(
            JSON.stringify({
                patches: [
                    {
                        pageId: "cara",
                        heading: "relationships",
                        targetPageId: "mira",
                        op: "upsert",
                        body: "Trusted navigator.",
                    },
                    {
                        pageId: "cara",
                        heading: "goals",
                        entryLabel: "Sealed letter",
                        op: "upsert",
                        body: "Deliver the sealed letter.",
                    },
                    {
                        pageId: "mira",
                        heading: "relationships",
                        targetPageId: "cara",
                        op: "upsert",
                        body: "x".repeat(141),
                    },
                ],
            }),
        );
        await finishRecording(t, terminal);
        const run = runRecord(t);
        expect(run.result).toBe("recorded");
        expect(run.usage?.stages.map(({ stage }) => stage)).toEqual(["analysis", "patch"]);
        expect(run.labels).toMatchObject({ cara: "Cara", mira: "Mira" });
        expect(run.receipt?.warnings).toContainEqual(
            expect.objectContaining({
                kind: "relationshipTooLong",
                pageId: "mira",
                heading: "relationships",
            }),
        );
        expect(run.receipt?.pages).toContainEqual(
            expect.objectContaining({
                pageId: "cara",
                sections: expect.arrayContaining([
                    expect.objectContaining({
                        heading: "relationships",
                        relationshipTarget: "Mira",
                    }),
                    expect.objectContaining({ heading: "goals", entryLabel: "Sealed letter" }),
                ]),
            }),
        );
        for (const row of run.receipt!.pages.flatMap(({ sections }) => sections)) {
            expect(row).not.toHaveProperty("beforeHash");
            expect(row).not.toHaveProperty("afterHash");
        }
        const savedCara = pageRecords(t).find(({ id }) => id === "cara")!;
        expect(savedCara.relationships).toEqual(
            expect.arrayContaining([
                expect.objectContaining({ target: { kind: "name", name: "Oren" }, standing: "Harbor informant." }),
                expect.objectContaining({
                    target: { kind: "page", pageId: "mira", fallbackName: "Mira" },
                    standing: "Trusted navigator.",
                }),
            ]),
        );
        expect(pageRecords(t).find(({ id }) => id === "mira")!.relationships ?? []).toEqual([]);
        expect(t.embeddings.bodies.flatMap(({ input }) => input)).toContain(
            "Cara: relationships - Mira: Trusted navigator.",
        );
    });

    it("compacts each overflowing section in the recording commit and warms only its final body", async () => {
        const t = structuredHarness();
        const page = { ...memoryRecords(["harbor"], "Harbor").pages[0], type: "note" as const };
        page.sections.push({ ...page.sections[0], heading: "Untouched", body: "Keep these exact words" });
        const writes = vi.spyOn(t.store.memory, "write");
        cleanups.push(() => {
            writes.mockRestore();
        });
        const draft = analysis({ summary: "e".repeat(LIMITS.eventSummaryChars) });
        const { terminal, patchRequest, analysisAnswer } = await beginPagePatch(t, [page], draft);
        const targets = [
            {
                heading: "Gate",
                body: "g".repeat(MEMORY_SECTION_BUDGETS.note + 200),
                shorter: "g".repeat(MEMORY_SECTION_BUDGETS.note + 1),
            },
            {
                heading: "Hearth",
                body: "h".repeat(MEMORY_SECTION_BUDGETS.note + 100),
                shorter: "The hearth is lit.",
            },
        ];
        const patchAnswer = JSON.stringify({
            patches: targets.map(({ heading, body }) => ({ pageId: page.id, heading, op: "upsert", body })),
        });
        t.clock.now += 20;
        patchRequest.answer(patchAnswer);
        const compactRequest = await nextPatch(t, patchRequest.index + 1, terminal);
        const targetChars = Math.floor(MEMORY_SECTION_BUDGETS.note * 0.85);
        expect(compactRequest.body.messages.filter((message: OpenAIChat) => message.role === "user")).toEqual([
            {
                role: "user",
                content: `Sections:\n${targets
                    .map(({ heading, body }) =>
                        JSON.stringify({
                            pageId: page.id,
                            type: "note",
                            title: "Harbor",
                            heading,
                            targetChars,
                            body,
                        }),
                    )
                    .join("\n")}`,
            },
        ]);
        expect(contents(t).events).toEqual([]);
        expect(runRecord(t).result).toBe("pending");
        expect(pageRecords(t)).toEqual([page]);
        t.clock.now += 30;
        const compactAnswer = JSON.stringify({
            compactions: targets.map(({ heading, shorter }) => ({ pageId: page.id, heading, body: shorter })),
        });
        compactRequest.answer(compactAnswer);
        const answers = [analysisAnswer, patchAnswer, compactAnswer];
        await finishRecording(t, terminal);
        expect(t.provider.requests).toHaveLength(3);
        const saved = t.store.memory.readRecord("c", "k1", "pages", page.id)!.data;
        const run = runRecord(t);
        const recorded = eventRecord(t);
        expect(recorded).toMatchObject({ ...draft, writerRun: run.id });
        expect(contents(t).runs).toHaveLength(1);
        const inputTokens = t.provider.requests.reduce(
            (sum, request) =>
                sum +
                request.body.messages.reduce(
                    (count: number, message: OpenAIChat) => count + message.content.length + CHAT_ADDITIONAL,
                    0,
                ),
            0,
        );
        const outputTokens = answers.reduce((sum, answer) => sum + answer.length, 0);
        expect(run).toMatchObject({
            result: "recorded",
            eventId: recorded.id,
            durationMs: 50,
            inputTokens,
            outputTokens,
            receipt: { state: "recorded", inputTokens, outputTokens },
        });
        expect(saved.sections.find(({ heading }) => heading === "Untouched")).toEqual(page.sections[1]);
        for (const target of targets) {
            expect(saved.sections.find(({ heading }) => heading === target.heading)).toMatchObject({
                body: target.shorter,
                provenance: [recorded.id],
                sources: run.window,
            });
            const history = saved.history.filter(
                ({ heading, kind }) => heading === target.heading && kind === "compact",
            );
            expect(history).toEqual([
                expect.objectContaining({
                    heading: target.heading,
                    kind: "compact",
                    eventId: recorded.id,
                    before: { body: target.body, provenance: [recorded.id], sources: run.window },
                }),
            ]);
            expect(run.receipt!.pages.find(({ pageId }) => pageId === page.id)!.sections).toContainEqual({
                heading: target.heading,
                historyId: history[0].id,
            });
        }
        expect(run.receipt!.warnings).toEqual(
            targets.map(({ heading, body, shorter }) => ({
                kind: "compacted",
                pageId: page.id,
                heading,
                detail: `Harbor: ${heading} (${body.length} → ${shorter.length})`,
            })),
        );
        expect(t.chat("k1")!.message.find(({ chatId }) => chatId === "m2")!.generationInfo!.memory).toEqual(
            run.receipt,
        );
        // Seeding and opening the pending run precede the one write of all recording results.
        expect(writes).toHaveBeenCalledTimes(3);
        expect(writes.mock.calls[2][3]).toMatchObject({
            events: [expect.objectContaining({ id: recorded.id, summary: draft.summary, writerRun: run.id })],
            runs: [run],
            pages: expect.arrayContaining([saved]),
        });
        expect(t.embeddings.bodies.flatMap(({ input }) => input)).toEqual([
            draft.summary,
            ...targets.map(({ heading, shorter }) => `Harbor: ${heading}\n${shorter}`),
        ]);
    });

    it("makes no compaction call for locked, disputed, identical, or untouched sections, or a correction a disputed join keeps", async () => {
        const t = structuredHarness();
        const body = "x".repeat(MEMORY_SECTION_BUDGETS.location + 1);
        const pages = memoryRecords(["locked", "corrected", "disputed", "identical", "untouched"]).pages;
        for (const page of pages) {
            page.title = page.id;
            page.sections[0].heading = "overview";
        }
        pages[0].sections[0] = { ...pages[0].sections[0], locked: true, body };
        pages[1].sections[0].userCorrected = true;
        pages[3].sections[0].body = body;
        pages[4].sections[0].body = body;
        const { terminal, patchRequest } = await beginPagePatch(t, pages);
        patchRequest.answer(
            JSON.stringify({
                patches: pages.map(({ id }) => ({
                    pageId: id,
                    heading: id === "untouched" ? "currentState" : "overview",
                    op: "upsert",
                    body: id === "untouched" ? "Lit" : body,
                    ...(id === "disputed" || id === "corrected" ? { conflict: "contradiction", confidence: 0 } : {}),
                })),
            }),
        );
        await finishRecording(t, terminal);
        expect(t.provider.requests).toHaveLength(2);
        const saved = pageRecords(t);
        expect(saved.find(({ id }) => id === "locked")).toEqual(pages[0]);
        expect(saved.find(({ id }) => id === "corrected")!.sections[0]).toMatchObject({
            body: `${pages[1].sections[0].body}\n[disputed] ${body}`,
            userCorrected: true,
        });
        expect(saved.find(({ id }) => id === "disputed")!.sections[0]).toMatchObject({
            body: `${pages[2].sections[0].body}\n[disputed] ${body}`,
            disputed: true,
        });
        expect(saved.find(({ id }) => id === "identical")!.sections[0].body).toBe(body);
        expect(saved.find(({ id }) => id === "untouched")!.sections[0]).toEqual(pages[4].sections[0]);
        expect(saved.flatMap(({ history }) => history).filter(({ kind }) => kind === "compact")).toEqual([]);
        expect(runRecord(t).receipt!.warnings.filter(({ kind }) => kind.startsWith("compaction"))).toEqual([
            { kind: "compactionSkipped", pageId: "corrected", heading: "overview", detail: "corrected: overview" },
            { kind: "compactionSkipped", pageId: "disputed", heading: "overview", detail: "disputed: overview" },
        ]);
        expect(contents(t).events).toHaveLength(1);
    });

    it("records the event and lists every target a batch or a single call left long", async () => {
        const t = structuredHarness();
        const [harbor, pier] = memoryRecords(["harbor", "pier"]).pages;
        harbor.title = "Harbor";
        pier.title = "Pier";
        harbor.sections = [
            { ...harbor.sections[0], heading: "overview", body: "Old" },
            { ...harbor.sections[0], heading: "currentState", body: "Old" },
        ];
        pier.sections = [
            { ...pier.sections[0], heading: "overview", body: "Old" },
            { ...pier.sections[0], heading: "currentState", body: "Old" },
        ];
        const targets = [
            { pageId: harbor.id, title: harbor.title, heading: "overview" },
            { pageId: harbor.id, title: harbor.title, heading: "currentState" },
            { pageId: pier.id, title: pier.title, heading: "overview" },
            { pageId: pier.id, title: pier.title, heading: "currentState" },
        ];
        const body = "x".repeat(MEMORY_SECTION_BUDGETS.location + 1);
        const { terminal, patchRequest } = await beginPagePatch(t, [harbor, pier]);
        patchRequest.answer(
            JSON.stringify({
                patches: targets.map(({ pageId, heading }) => ({ pageId, heading, op: "upsert", body })),
            }),
        );
        const userText = (request: typeof patchRequest): string =>
            request.body.messages.find((message: OpenAIChat) => message.role === "user").content;
        const batch = await nextPatch(t, patchRequest.index + 1, terminal);
        expect(
            userText(batch)
                .split("\n")
                .slice(1)
                .map((line) => {
                    const parsed = JSON.parse(line);
                    return [parsed.pageId, parsed.heading];
                }),
        ).toEqual(targets.slice(0, 3).map(({ pageId, heading }) => [pageId, heading]));
        batch.answer(
            JSON.stringify({
                compactions: [
                    { pageId: targets[1].pageId, heading: targets[1].heading, body },
                    { pageId: targets[2].pageId, heading: targets[2].heading, body: "Short" },
                ],
            }),
        );
        const single = await nextPatch(t, batch.index + 1, terminal);
        expect(userText(single)).toBe(
            `Page:\n${JSON.stringify({ type: "location", title: targets[3].title, heading: targets[3].heading })}\n\nSection:\n${body}`,
        );
        single.fail("Compaction provider failed");
        await finishRecording(t, terminal);
        expect(t.provider.requests).toHaveLength(4);
        expect(eventRecord(t).summary).toBe(analysis().summary);
        const savedHarbor = t.store.memory.readRecord("c", "k1", "pages", harbor.id)!.data;
        const savedPier = t.store.memory.readRecord("c", "k1", "pages", pier.id)!.data;
        expect(savedHarbor.sections.map(({ body }) => body)).toEqual([body, body]);
        expect(savedPier.sections.map(({ body }) => body)).toEqual(["Short", body]);
        expect(savedPier.history.filter(({ kind }) => kind === "compact").map(({ heading }) => heading)).toEqual([
            targets[2].heading,
        ]);
        expect(runRecord(t)).toMatchObject({
            result: "recorded",
            receipt: {
                state: "recorded",
                warnings: [
                    {
                        kind: "compactionFailed",
                        pageId: targets[0].pageId,
                        heading: targets[0].heading,
                        detail: `${targets[0].title}: ${targets[0].heading}`,
                    },
                    {
                        kind: "compactionNotSmaller",
                        pageId: targets[1].pageId,
                        heading: targets[1].heading,
                        detail: `${targets[1].title}: ${targets[1].heading}`,
                    },
                    {
                        kind: "compactionFailed",
                        pageId: targets[3].pageId,
                        heading: targets[3].heading,
                        detail: `${targets[3].title}: ${targets[3].heading}`,
                    },
                    {
                        kind: "compacted",
                        pageId: targets[2].pageId,
                        heading: targets[2].heading,
                        detail: `${targets[2].title}: ${targets[2].heading} (${body.length} → 5)`,
                    },
                ],
            },
        });
    });

    it("drops a completed compaction when a concurrent lock makes the fresh patch group refuse", async () => {
        const t = structuredHarness();
        const page = memoryRecords(["harbor"], "Harbor").pages[0];
        page.sections = [
            { ...page.sections[0], heading: "overview" },
            { ...page.sections[0], heading: "currentState", body: "Unlit" },
        ];
        const { terminal, patchRequest } = await beginPagePatch(t, [page]);
        patchRequest.answer(
            JSON.stringify({
                patches: [
                    {
                        pageId: page.id,
                        heading: "overview",
                        op: "upsert",
                        body: "x".repeat(MEMORY_SECTION_BUDGETS.location + 1),
                    },
                    { pageId: page.id, heading: "currentState", op: "upsert", body: "Lit" },
                ],
            }),
        );
        const request = await nextPatch(t, patchRequest.index + 1, terminal);
        page.sections[1].locked = true;
        writeMemory(t.store, "c", "k1", { pages: [page] });
        request.answer('{"body":"Short"}');
        await finishRecording(t, terminal);
        expect(t.provider.requests).toHaveLength(3);
        expect(t.store.memory.readRecord("c", "k1", "pages", page.id)!.data).toEqual(page);
        expect(runRecord(t).receipt!.warnings).toEqual([
            { kind: "pageRefused", pageId: page.id, heading: "overview", detail: "Harbor: overview" },
            { kind: "lockedSection", pageId: page.id, heading: "currentState", detail: "Harbor: currentState" },
            { kind: "compactionStale", pageId: page.id, heading: "overview", detail: "Harbor: overview" },
        ]);
        expect(runRecord(t).receipt!.pages.find(({ pageId }) => pageId === page.id)).toBeUndefined();
        expect(contents(t).events).toHaveLength(1);
        expect(t.embeddings.bodies.flatMap(({ input }) => input)).toEqual([analysis().summary]);
    });

    it("ends the run without recording when the compaction request ends its memory host", async () => {
        const t = structuredHarness();
        const runInJob = t.hostDeps.llm.runInJob;
        let calls = 0;
        t.hostDeps.llm.runInJob = async (spec) => {
            const response = await runInJob(spec);
            if (++calls === 3) spec.endJob("Compaction host stopped");
            return response;
        };
        const page = memoryRecords(["harbor"], "Harbor").pages[0];
        page.sections[0].heading = "overview";
        const { terminal, patchRequest } = await beginPagePatch(t, [page]);
        patchRequest.answer(
            JSON.stringify({
                patches: [
                    {
                        pageId: page.id,
                        heading: "overview",
                        op: "upsert",
                        body: "x".repeat(MEMORY_SECTION_BUDGETS.location + 1),
                    },
                ],
            }),
        );
        const request = await nextPatch(t, patchRequest.index + 1, terminal);
        request.answer('{"body":"Short"}');
        expect((await terminal).status).toMatchObject({ state: "failed", error: "Compaction host stopped" });
        await t.service.drain();
        expect(t.provider.requests).toHaveLength(3);
        expect(contents(t).events).toEqual([]);
        expect(pageRecords(t)).toEqual([page]);
        expect(runRecord(t)).toMatchObject({
            result: "failed",
            error: "Compaction host stopped",
            receipt: { state: "failed", reason: "hostFailure" },
        });
        expect(t.embeddings.bodies).toEqual([]);
    });

    it("rewrites the scene when automatically re-recording the newest event", async () => {
        const t = structuredHarness();
        t.store.onMessagesChanged((notice) => reconcileMessageChanges(t.store, notice));
        await recordOnly(t, {
            ...analysis({ summary: "We visited the old farm." }),
            scene: { place: "Old farm", time: "", state: "", participants: [] },
        });
        const old = eventRecord(t);
        t.write("k1", [{ op: "setText", id: "m2", text: "The old farm was red." }]);
        expect(eventRecord(t).rerecord).toBe(true);
        await recordOnly(t, {
            ...analysis({ summary: "The old farm was red." }),
            scene: { place: "Red old farm", time: "", state: "", participants: [] },
        });
        expect(
            pageRecords(t)
                .find(({ type }) => type === "scene")!
                .sections.find(({ heading }) => heading === "place")!.body,
        ).toBe("Red old farm");
        expect(t.store.memory.readRecord("c", "k1", "events", old.id)!.data).toEqual({ ...old, status: "retracted" });
        expect(contents(t).events).toHaveLength(2);
        expect(eventRecord(t)).toMatchObject({ status: "active", summary: "The old farm was red." });
    });

    it("commits admitted page candidates and surviving patch groups across a revision conflict", async () => {
        const t = structuredHarness({ owner: { globalLore: [{ comment: "Harbor", key: "Port, Quay" }] } });
        t.write("k1", [{ op: "setText", id: "m2", text: "Watcher reaches Harbor. The gate opens." }]);
        const cara: MemoryPage = {
            ...memoryRecords(["cara"], "Cara").pages[0],
            type: "character",
            aliases: ["Watcher"],
            sections: [
                {
                    heading: "identity",
                    body: "Original identity",
                    locked: false,
                    provenance: [],
                    sources: [],
                    updatedAt: 1,
                },
                {
                    heading: "knowledge",
                    body: "User locked fact",
                    locked: true,
                    provenance: [],
                    sources: [],
                    updatedAt: 1,
                },
            ],
        };
        const scene: MemoryPage = {
            ...memoryRecords(["scene"], "Scene").pages[0],
            type: "scene",
            contextMode: "always",
            participants: ["cara"],
            sections: [],
        };
        const always = { ...memoryRecords(["always"], "Law").pages[0], contextMode: "always" as const };
        writeMemory(t.store, "c", "k1", {
            pages: [
                cara,
                scene,
                always,
                ...memoryRecords(
                    Array.from({ length: 40 }, (_, i) => `stranger-${i}`),
                    "Unrelated",
                ).pages,
            ],
        });
        const { request, terminal } = await beginAnalysis(t);
        const cast = request.body.messages.find((m: OpenAIChat) => m.role === "user").content.split("\n\nScene:")[0];
        expect(cast).toContain('"id":"cara"');
        expect(cast).toContain('"id":"always"');
        expect(cast).not.toContain('"id":"scene"');
        expect(cast).not.toContain("stranger-");
        const candidate = (title: string, type: MemoryPage["type"], confidence: number, aliases: string[] = []) => ({
            create: { title, type, aliases },
            confidence,
            reason: "A lasting subject",
        });
        const candidates = [
            candidate("Harbor", "location", LIMITS.createConfidence),
            candidate("Myth", "concept", LIMITS.createConfidence - 0.01),
            candidate("Watcher", "character", 0, ["Unapproved alias"]),
            candidate("Cara", "character", 0),
            candidate("Another scene", "scene", 1),
            { targetId: "scene", reason: "Move it", confidence: 1 },
        ];
        request.answer(
            JSON.stringify({
                ...analysis({
                    participants: ["Harbor", "Watcher", "Ghost"],
                    stateChanges: [
                        {
                            pageId: "Harbor",
                            section: "Gate",
                            before: "closed",
                            after: "open",
                            quote: "The gate opens.",
                        },
                    ],
                    knowledge: [
                        {
                            pageId: "Watcher",
                            fact: "Harbor opened",
                            stance: "knows",
                            knowers: ["Harbor", "Ghost"],
                            quote: "The gate opens.",
                        },
                        { pageId: "Harbor", fact: "Fabricated fact", stance: "knows", quote: "A quote never spoken" },
                        { pageId: "Ghost", fact: "Unknown subject", stance: "knows", quote: "The gate opens." },
                    ],
                    relationshipShifts: [{ from: "Watcher", to: "Harbor", direction: "arrives", note: "Visit" }],
                    openThreads: {
                        add: [{ title: "Return to Harbor", who: ["Watcher", "Ghost"] }],
                        close: [],
                        transitions: [],
                    },
                }),
                pageCandidates: candidates,
            }),
        );
        const patchRequest = await nextPatch(t, request.index + 1, terminal);
        const patchText = patchRequest.body.messages.find((m: OpenAIChat) => m.role === "user").content as string;
        const patchRows = patchText
            .split("\n\nEvent:\n")[0]
            .slice("Pages:\n".length)
            .split("\n")
            .map((line) => JSON.parse(line));
        const harborId = patchRows.find((row) => row.title === "Harbor").id as string;
        expect(patchRows.map((row) => row.id)).toEqual([harborId, "cara"]);
        const admitted = JSON.parse(patchText.split("\n\nEvent:\n")[1]);
        expect(admitted.participants).toEqual([harborId, "cara"]);
        expect(admitted.stateChanges).toEqual([
            { pageId: harborId, section: "Gate", before: "closed", after: "open", quote: "The gate opens." },
        ]);
        expect(admitted.knowledge).toEqual([
            {
                pageId: "cara",
                fact: "Harbor opened",
                stance: "knows",
                knowers: ["cara", harborId],
                quote: "The gate opens.",
            },
        ]);
        expect(patchText).not.toContain("Fabricated fact");
        expect(patchText).not.toContain("A quote never spoken");
        const concurrent = { id: "concurrent", title: "User's pending question", who: [], state: "open" as const };
        writeMemory(t.store, "c", "k1", { threads: [concurrent] });
        patchRequest.answer(
            JSON.stringify({
                patches: [
                    { pageId: harborId, heading: "overview", op: "upsert", body: "The gate is open." },
                    { pageId: "cara", heading: "identity", op: "upsert", body: "Must roll back" },
                    { pageId: "cara", heading: "knowledge", op: "upsert", body: "Must not overwrite" },
                ],
            }),
        );
        await finishRecording(t, terminal);
        expect(t.provider.requests).toHaveLength(2);
        const saved = eventRecord(t);
        expect(saved).toMatchObject({
            participants: [harborId, "cara"],
            stateChanges: admitted.stateChanges,
            knowledge: admitted.knowledge,
            relationshipShifts: [{ from: "cara", to: harborId, direction: "arrives", note: "Visit" }],
            openThreads: { add: [{ title: "Return to Harbor", who: ["cara"] }] },
        });
        expect(saved).not.toHaveProperty("speakerId");
        const harbor = t.store.memory.readRecord("c", "k1", "pages", harborId)!.data;
        expect(harbor).toMatchObject({
            title: "Harbor",
            aliases: ["Port", "Quay"],
            sections: [
                {
                    heading: "overview",
                    body: "The gate is open.",
                    provenance: [saved.id],
                    sources: runRecord(t).window,
                },
            ],
        });
        expect(harbor.history).toEqual([
            expect.objectContaining({ heading: null, before: null, kind: "create", eventId: saved.id }),
            expect.objectContaining({ heading: "overview", before: null, kind: "create", eventId: saved.id }),
        ]);
        expect(t.store.memory.readRecord("c", "k1", "pages", "cara")!.data).toMatchObject({
            aliases: ["Watcher"],
            sections: cara.sections,
            history: [],
            links: [harborId],
        });
        expect(pageRecords(t).filter(({ title }) => ["Myth", "Another scene"].includes(title))).toEqual([]);
        expect(t.store.memory.readRecord("c", "k1", "threads", "concurrent")!.data).toEqual(concurrent);
        expect(runRecord(t).receipt).toMatchObject({
            state: "recorded",
            refused: [
                { candidate: candidates[1], refusal: "lowConfidence" },
                { candidate: candidates[4], refusal: "sceneOwned" },
                { candidate: candidates[5], refusal: "sceneOwned" },
            ],
            unverified: [
                { kind: "knowledge", text: "A quote never spoken", reason: "quoteNotFound" },
                { kind: "knowledge", text: "The gate opens.", reason: "unknownPage" },
            ],
        });
        expect(runRecord(t).receipt!.warnings).toEqual(
            expect.arrayContaining([
                expect.objectContaining({ kind: "unknownPage", pageId: "Ghost" }),
                expect.objectContaining({ kind: "pageRefused", pageId: "cara", heading: "identity" }),
                expect.objectContaining({ kind: "lockedSection", pageId: "cara", heading: "knowledge" }),
            ]),
        );
        expect(t.embeddings.bodies.flatMap(({ input }) => input)).toEqual([
            "Cara promises to return.",
            "Harbor: overview\nThe gate is open.",
            "Harbor opened",
        ]);
    });

    it("warns when a new page alias names an existing page and updates title matches without warnings", async () => {
        for (const title of ["Mira Vale", "Mira"]) {
            const t = structuredHarness();
            t.write("k1", [
                { op: "setText", id: "m1", text: "Mira returns to the harbor." },
                { op: "setText", id: "m2", text: "Mira Vale arrives with the lost map." },
            ]);
            const existing: MemoryPage = {
                ...memoryRecords(["mira"], "Mira").pages[0],
                type: "character",
                sections: [
                    {
                        heading: "identity",
                        body: "Mira is a cartographer.",
                        locked: false,
                        provenance: [],
                        sources: [],
                        updatedAt: 1,
                    },
                ],
            };
            writeMemory(t.store, "c", "k1", { pages: [existing] });
            const createsPage = title !== existing.title;
            const { request, terminal } = await beginAnalysis(t);
            request.answer(
                JSON.stringify({
                    ...analysis({ title: "A return", summary: "Mira returns with the map." }),
                    pageCandidates: [
                        {
                            create: { type: "character", title, aliases: createsPage ? ["Mira"] : [] },
                            confidence: 1,
                            reason: "Mira recovered the map.",
                        },
                    ],
                }),
            );
            const patchRequest = await nextPatch(t, request.index + 1, terminal);
            const patchText = patchRequest.body.messages.find((m: OpenAIChat) => m.role === "user").content as string;
            const target = JSON.parse(patchText.slice("Pages:\n".length).split("\n")[0]);
            patchRequest.answer(
                JSON.stringify({
                    patches: [
                        { pageId: target.id, heading: "identity", op: "upsert", body: "Mira recovered the map." },
                    ],
                }),
            );
            await finishRecording(t, terminal);

            const pages = pageRecords(t).filter(({ type }) => type === "character");
            expect(pages).toHaveLength(createsPage ? 2 : 1);
            const saved = pages.find((page) => page.title === title)!;
            expect(saved.sections[0].body).toBe("Mira recovered the map.");
            if (createsPage) {
                expect(saved.id).not.toBe(existing.id);
                expect(saved.aliases).toEqual(["Mira"]);
                expect(pages.find(({ id }) => id === existing.id)).toEqual(existing);
            } else {
                expect(saved.id).toBe(existing.id);
            }
            expect(runRecord(t).receipt!.refused).toEqual([]);
            expect
                .soft(runRecord(t).receipt!.warnings)
                .toEqual(createsPage ? [{ kind: "aliasCollision", pageId: saved.id, detail: "Mira Vale ↔ Mira" }] : []);
        }
    });

    it("records refused candidates and repeated events without calling the patch model or creating entities", async () => {
        const t = structuredHarness();
        const low = {
            create: { title: "Rumor", type: "concept", aliases: [] },
            reason: "Uncertain",
            confidence: LIMITS.createConfidence - 0.01,
        };
        await recordOnly(t, {
            ...analysis(),
            pageCandidates: [
                low,
                { create: { title: "Scene", type: "scene", aliases: [] }, reason: "Scene", confidence: 1 },
            ],
        });
        expect(t.provider.requests).toHaveLength(1);
        expect(pageRecords(t)).toEqual([
            expect.objectContaining({
                type: "scene",
                sections: [],
                history: [expect.objectContaining({ heading: null, kind: "create" })],
            }),
        ]);
        expect(runRecord(t).receipt!.refused).toEqual([
            { candidate: low, refusal: "lowConfidence" },
            expect.objectContaining({ refusal: "sceneOwned" }),
        ]);
        const before = pageRecords(t);
        const id = eventRecord(t).id;
        const strong = { ...low, confidence: LIMITS.createConfidence };
        await recordOnly(t, { ...analysis(), pageCandidates: [strong] }, writerInput(t, "m5"));
        expect(t.provider.requests).toHaveLength(2);
        expect(contents(t).events.map(({ id }) => id)).toEqual([id]);
        expect(eventRecord(t)).toMatchObject({ id, repeatCount: 1 });
        expect(pageRecords(t)).toEqual(before);
        expect(runRecord(t).receipt!.refused).toEqual([{ candidate: strong, refusal: "repeatedEvent" }]);
    });

    it.each(["solo", "multi-speaker group"] as const)(
        "does not create a speaker page from stored attribution in a %s chat",
        async (kind) => {
            const t = structuredHarness({
                owner:
                    kind === "multi-speaker group"
                        ? {
                              type: "group",
                              characters: ["member", "other-member"],
                              characterTalks: [1, 1],
                              characterActive: [true, true],
                          }
                        : {},
                hypaSettings: {
                    structured: { cadence: "everyK", cadenceTurns: kind === "multi-speaker group" ? 2 : 1 },
                },
            });
            t.store.put(
                t.kinds.get("characters")!,
                "member",
                { chaId: "member", type: "character", name: "Mira", nickname: "Captain", globalLore: [] },
                null,
            );
            t.store.put(
                t.kinds.get("characters")!,
                "other-member",
                { chaId: "other-member", type: "character", name: "Nora", globalLore: [] },
                null,
            );
            t.write("k1", [
                { op: "patchMessage", id: "m2", set: { saying: "member" } },
                { op: "patchMessage", id: "m4", set: { saying: "other-member" } },
            ]);
            await recordOnly(t, analysis(), writerInput(t, kind === "multi-speaker group" ? "m5" : "m3"));
            expect(pageRecords(t).filter(({ type }) => type === "character")).toEqual([]);
            expect(eventRecord(t)).not.toHaveProperty("speakerId");
            expect(t.provider.requests).toHaveLength(1);
            const promptText = JSON.stringify(t.provider.requests[0]);
            expect(promptText).toContain("[m:m2] Mira:");
            if (kind === "multi-speaker group") {
                expect(promptText).toContain("[m:m4] Nora:");
            }
        },
    );

    it("rewrites one scene without patches, preserves blank and locked fields, and carries attendance into retrieval", async () => {
        const t = structuredHarness();
        writeMemory(t.store, "c", "k1", { pages: memoryRecords(["cara", "mira"]).pages });
        await recordOnly(t, {
            ...analysis(),
            scene: { place: "Inn", time: "Dawn", state: "Waiting", participants: ["cara"] },
        });
        const first = pageRecords(t).find(({ type }) => type === "scene")!;
        expect(first.sections.map(({ heading, body }) => ({ heading, body }))).toEqual([
            { heading: "place", body: "Inn" },
            { heading: "time", body: "Dawn" },
            { heading: "state", body: "Waiting" },
        ]);
        writeMemory(t.store, "c", "k1", {
            pages: [
                {
                    ...first,
                    sections: first.sections.map((section) => ({ ...section, locked: section.heading === "place" })),
                },
            ],
        });
        await recordOnly(
            t,
            {
                ...analysis({
                    summary: "Mira arrives at the inn.",
                    openThreads: {
                        add: [{ title: "Ask Mira about the gate", who: ["mira"] }],
                        close: [],
                        transitions: [],
                    },
                }),
                scene: { place: "Harbor", time: " ", state: "Mira arrives", participants: ["mira"] },
            },
            writerInput(t, "m5"),
        );
        const scenes = pageRecords(t).filter(({ type }) => type === "scene");
        expect(scenes).toHaveLength(1);
        expect(scenes[0]).toMatchObject({
            id: first.id,
            participants: ["mira"],
            sections: [
                { ...first.sections[0], locked: true },
                first.sections[1],
                expect.objectContaining({
                    heading: "state",
                    body: "Mira arrives",
                    provenance: [eventRecord(t).id],
                }),
            ],
        });
        expect(scenes[0].history.at(-1)).toMatchObject({
            heading: "state",
            kind: "change",
            eventId: eventRecord(t).id,
            before: { body: "Waiting", provenance: [eventRecord(t, 0).id], sources: first.sections[2].sources },
        });
        expect(runRecord(t).receipt!.warnings).toEqual([
            expect.objectContaining({ kind: "lockedSection", pageId: first.id, heading: "place" }),
        ]);
        expect(t.provider.requests).toHaveLength(2);
        expect(t.embeddings.bodies.flatMap(({ input }) => input)).toEqual([
            "Cara promises to return.",
            "Mira arrives at the inn.",
        ]);
        const records = readMemoryRecords(t.store, "c", "k1");
        expect(records.stage).toEqual(["mira"]);
        const scope = t.jobScope("k1");
        const { host } = createMemoryTaskHost({
            scope,
            input: writerInput(t),
            deps: t.hostDeps,
            signal: new AbortController().signal,
            fence: () => {},
        });
        const settings = normalizeStructuredMemorySettings({
            flowEvents: 0,
            laneSplit: "manual",
            laneTargets: { events: 0, pages: 0, evidence: 0, threads: 100 },
        });
        const selected = await retrieveLanes(host, {
            ...records,
            entries: [],
            window: { start: 0, dropped: new Set() },
            settings,
            targets: settings.laneTargets,
        });
        expect(selected.lanes.find(({ lane }) => lane === "threads")!.items).toEqual([
            expect.objectContaining({ id: records.threads[0].id, reason: "onStage" }),
        ]);
    });

    it("does not warm changed page sections when the pages lane is disabled", async () => {
        const t = structuredHarness({
            hypaSettings: { structured: { cadence: "everyTurn", laneSplit: "manual", laneTargets: { pages: 0 } } },
        });
        const harbor = memoryRecords(["harbor"], "Harbor").pages[0];
        harbor.sections[0].heading = "overview";
        writeMemory(t.store, "c", "k1", { pages: [harbor] });
        const { request, terminal } = await beginAnalysis(t);
        request.answer(
            JSON.stringify({
                ...analysis(),
                pageCandidates: [{ targetId: "harbor", reason: "Gate opens", confidence: 1 }],
            }),
        );
        const patchRequest = await nextPatch(t, request.index + 1, terminal);
        patchRequest.answer(
            JSON.stringify({ patches: [{ pageId: "harbor", heading: "overview", op: "upsert", body: "Open" }] }),
        );
        await finishRecording(t, terminal);
        expect(t.store.memory.readRecord("c", "k1", "pages", "harbor")!.data.sections[0].body).toBe("Open");
        expect(t.embeddings.bodies.flatMap(({ input }) => input)).toEqual(["Cara promises to return."]);
    });

    it("warms committed events and changed page sections under auto despite stored zero counts", async () => {
        const t = structuredHarness({
            hypaSettings: {
                structured: { cadence: "everyTurn", laneSplit: "auto", laneTargets: { events: 0, pages: 0 } },
            },
        });
        const harbor = memoryRecords(["harbor"], "Harbor").pages[0];
        harbor.sections[0].heading = "overview";
        writeMemory(t.store, "c", "k1", { pages: [harbor] });
        const { request, terminal } = await beginAnalysis(t);
        request.answer(
            JSON.stringify({
                ...analysis(),
                pageCandidates: [{ targetId: "harbor", reason: "Gate opens", confidence: 1 }],
            }),
        );
        const patchRequest = await nextPatch(t, request.index + 1, terminal);
        patchRequest.answer(
            JSON.stringify({ patches: [{ pageId: "harbor", heading: "overview", op: "upsert", body: "Open" }] }),
        );
        await finishRecording(t, terminal);
        expect(t.store.memory.readRecord("c", "k1", "pages", "harbor")!.data.sections[0].body).toBe("Open");
        expect(t.embeddings.bodies.flatMap(({ input }) => input).sort()).toEqual([
            "Cara promises to return.",
            "Harbor: overview\nOpen",
        ]);
    });

    it("does not warm deferred page texts under auto when the pages share is 0", async () => {
        const t = structuredHarness({
            hypaSettings: {
                structured: { laneSplit: "auto", laneShares: { pages: 0 }, laneTargets: { events: 0, pages: 900 } },
            },
        });
        const source = t.chat("k1")!.message[0];
        const harbor = memoryRecords(["harbor"], "Harbor").pages[0];
        harbor.sections[0].heading = "overview";
        writeMemory(t.store, "c", "k1", {
            events: [event("promise", [{ messageId: source.chatId!, index: 0, hash: messageSourceHash(source) }])],
            pages: [harbor],
        });
        t.service.warmVectors(writerInput(t));
        await turns(1);
        await t.service.drain();
        expect(t.embeddings.bodies.flatMap(({ input }) => input)).toEqual(["Recorded promise"]);
    });

    it("warms deferred event and page texts under auto despite stored zero counts", async () => {
        const t = structuredHarness({
            hypaSettings: { structured: { laneSplit: "auto", laneTargets: { events: 0, pages: 0 } } },
        });
        const source = t.chat("k1")!.message[0];
        const harbor = memoryRecords(["harbor"], "Harbor").pages[0];
        harbor.sections[0].heading = "overview";
        writeMemory(t.store, "c", "k1", {
            events: [event("promise", [{ messageId: source.chatId!, index: 0, hash: messageSourceHash(source) }])],
            pages: [harbor],
        });
        t.service.warmVectors(writerInput(t));
        await turns(1);
        await t.service.drain();
        expect(t.embeddings.bodies.flatMap(({ input }) => input).sort()).toEqual([
            "Harbor: overview\nHarbor",
            "Recorded promise",
        ]);
    });
});
