// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { translationSourceHash } from "../../../shared/translation/hash.ts";
import { createTranslatorPreset } from "../../../shared/translatorPresets.ts";
import { TRANSLATION_DEADLINE_MS } from "../translation/runner.ts";
import { createTranslationRunnerHarness, deferred, group, m, silenceTranslationLogs, tr } from "./translateHarness.ts";

silenceTranslationLogs();

describe("createTranslationRunner over a fake request layer", () => {
    const {
        build,
        calls,
        chatBatch,
        counts,
        deleteChat,
        enableAutoTranslation,
        fake,
        kindOf,
        message,
        patch,
        pendingAnswers,
        readChat,
        req,
        single,
        target,
        until,
    } = createTranslationRunnerHarness();

    function useTwoSteps() {
        const preset = createTranslatorPreset("Translate and polish", {
            steps: [{ prompt: "Translate {{slot::content}}" }, { prompt: "Polish {{slot::prev}}" }],
        });
        patch("translatorPresets", { items: [preset], selectedId: preset.id });
    }

    it("translates with the pinned name and translator note after the head changes", async () => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        const { runner, store } = build();
        const preset = createTranslatorPreset("Card context", {
            steps: [{ prompt: "{{char}}: {{slot::tnote}}\n{{slot::content}}" }],
        });
        patch("translatorPresets", { items: [preset], selectedId: preset.id });
        store.put(
            kindOf("characterVersions"),
            "v1",
            {
                id: "v1",
                characterId: "c",
                label: "v1",
                createdAt: 1,
                card: { name: "Name v1", translatorNote: "Note v1" },
            },
            null,
        );
        const head = store.get(kindOf("characters"), "c")!;
        store.put(
            kindOf("characters"),
            "c",
            {
                ...(head.data as object),
                name: "Name v2",
                translatorNote: "Note v2",
                versions: [{ id: "v1", label: "v1", characterVersion: "1", createdAt: 1 }],
            },
            head.revision,
            { versionChange: true },
        );
        chatBatch([{ op: "meta", set: { characterVersionId: "v1" } }]);
        expect(await runner.translate(req("m0"))).toMatchObject({ ok: true, outcome: "applied" });
        expect(calls[0].parseCbs(calls[0].arg.formated[0].content, { chaId: "c", chatId: "k" })).toBe(
            "Name v1: Note v1\ntext 0",
        );
        expect(message("m0").translation?.text).toBe("번역");
        chatBatch([{ op: "meta", unset: ["characterVersionId"] }]);
        expect(await runner.translate(req("m1"))).toMatchObject({ ok: true, outcome: "applied" });
        expect(calls[1].parseCbs(calls[1].arg.formated[0].content, { chaId: "c", chatId: "k" })).toBe(
            "Name v2: Note v2\ntext 1",
        );
    });

    it("replaces a held first step after a source edit and runs only the replacement's second step", async () => {
        const { runner } = build();
        useTwoSteps();
        const pending = pendingAnswers();
        const old = runner.translate(req("m0"));
        await until(() => pending.length === 1);
        chatBatch([{ op: "setText", id: "m0", text: "edited source" }]);
        const replacement = runner.translate(req("m0"));
        expect(calls[0].signal.aborted).toBe(true);
        expect(await old).toEqual({ ok: true, outcome: "ignored", translation: null });
        await until(() => pending.length === 2);
        expect(contents()).toEqual(["Translate text 0", "Translate edited source"]);
        pending[1].resolve({ type: "success", result: "edited draft" });
        await until(() => pending.length === 3);
        expect(contents()[2]).toBe("Polish edited draft");
        pending[2].resolve({ type: "success", result: "polished edit" });
        const applied = await replacement;
        expect(applied).toMatchObject({
            ok: true,
            outcome: "applied",
            translation: { text: "polished edit", sourceHash: translationSourceHash("edited source") },
        });

        pending[0].resolve({ type: "success", result: "stale draft" });
        await until(() => runner.workingCount() === 0);
        expect(calls[1].jobId).not.toBe(calls[0].jobId);
        expect(calls.map(({ jobId }) => jobId)).toEqual([calls[0].jobId, calls[1].jobId, calls[1].jobId]);
        expect(message("m0").translation).toEqual(applied.ok && applied.translation);
    });

    it.each([
        { interruption: "chat deletion", status: 404, error: "The chat no longer exists" },
        { interruption: "chat trash", status: 409, error: "chatTrashed" },
        { interruption: "maintenance pause", status: 503, error: "The server data is being replaced" },
    ])("stops before the next pipeline step on $interruption", async ({ interruption, status, error }) => {
        const { runner, store } = build();
        useTwoSteps();
        const pending = pendingAnswers();
        const run = runner.translate(req("m0"));
        await until(() => pending.length === 1);
        if (interruption === "chat deletion") {
            deleteChat();
        } else if (interruption === "chat trash") {
            store.applyChanges({ chats: [group("spare", null, [{ op: "create", chat: {} as never }])] });
            const revision = store.chatRevision("c", "k")!;
            expect(
                store.changeChatTrash("trash", { characterId: "c", chatId: "k", revision }, store.epoch(), () => false),
            ).toMatchObject({ revision: expect.any(String) });
        } else {
            runner.pause(error);
            expect(await run).toEqual({ ok: false, status, error });
        }
        pending[0].resolve({ type: "success", result: "discarded draft" });
        expect(await run).toEqual({ ok: false, status, error });
        await until(() => runner.workingCount() === 0);
        expect(contents()).toEqual(["Translate text 0"]);
        if (interruption === "chat deletion") {
            expect(readChat().data).toBeNull();
        } else {
            expect(message("m0").translation).toBeUndefined();
        }
    });

    it("runs the preset's steps as detached translate requests over the chat and stores the last output", async () => {
        const { runner } = build({ now: () => 1234 });
        const preset = createTranslatorPreset("Two steps", {
            steps: [
                {
                    prompt: "To {{slot}} from {{slot::from}}; note: {{slot::tnote}}\n{{slot::content}}",
                    maxResponse: 123,
                },
                { prompt: "Polish {{slot::prev}}", maxResponse: 45 },
            ],
        });
        patch("translatorPresets", { items: [createTranslatorPreset("Other"), preset], selectedId: preset.id });
        fake.answer = async () => ({ type: "success", result: calls.length === 1 ? "<think>hm</think>one" : "two" });

        const result = await runner.translate(req("m0"));
        const translation = {
            text: "two",
            sourceHash: translationSourceHash("text 0"),
            presetId: preset.id,
            targetLanguage: "ko",
            translatedAt: 1234,
        };
        expect(result).toEqual({ ok: true, outcome: "applied", translation });
        expect(message("m0").translation).toEqual(translation);
        expect(calls).toHaveLength(2);
        const [first, second] = calls;
        expect(first.arg.formated).toEqual([{ role: "system", content: "To ko from en; note: keep names\ntext 0" }]);
        expect(first.arg).toMatchObject({ useStreaming: false, noMultiGen: true, maxTokens: 123 });
        expect(second.arg.formated).toEqual([{ role: "system", content: "Polish one" }]);
        expect(second.arg.maxTokens).toBe(45);
        expect(first.jobId).toMatch(/^translate-/);
        expect(second.jobId).toBe(first.jobId);
        expect(first.mode).toBe("translate");
        expect(first.loaded.db.aiModel).toBeDefined();
        // Detached: no plugin callback, no tools, no inlay, no tool records; CBS runs over the chat.
        expect(await first.channel.callback("bodyIntercepter", { body: {}, type: "x" }, {})).toMatchObject({
            outcome: "refused",
            refusal: "unregistered",
        });
        expect(first.tools).toMatchObject({ descriptors: [], limit: 0 });
        expect(first.tools.charge()).toBe(false);
        await expect(first.tools.call("x", {})).rejects.toThrow("A translation calls no tools");
        await expect(first.inlays.saveSignature("sig" as never, "x" as never)).rejects.toThrow(
            "A translation stores no inlay",
        );
        expect(first.toolCalls.read()).toBeUndefined();
        expect(first.parseCbs("{{char}} / {{user}}", { chaId: "c", chatId: "k" })).toMatch(/^Cara \/ /);
        expect(first.signal.aborted).toBe(false);
        expect(runner.runningCount()).toBe(0);
        expect(runner.workingCount()).toBe(0);
    });

    it("sends a profile step's profile as the request's profileId and an inheriting step's request without one, every step in translate mode", async () => {
        const { runner } = build();
        const preset = createTranslatorPreset("Mixed", {
            steps: [
                { prompt: "A {{slot::content}}", model: { mode: "profile", profileId: "profile-a" } },
                { prompt: "B {{slot::prev}}" },
                { prompt: "C {{slot::prev}}", model: { mode: "profile", profileId: "profile-c" } },
            ],
        });
        patch("translatorPresets", { items: [preset], selectedId: preset.id });
        expect(await runner.translate(req("m0"))).toMatchObject({ ok: true, outcome: "applied" });
        expect(calls.map((call) => [call.mode, call.arg.profileId, Object.hasOwn(call.arg, "profileId")])).toEqual([
            ["translate", "profile-a", true],
            ["translate", undefined, false],
            ["translate", "profile-c", true],
        ]);
        expect(calls.map((call) => call.arg.formated[0].content)).toEqual(["A text 0", "B 번역", "C 번역"]);
    });

    it("translates with the chat's own translator preset when it names one, the global selection otherwise, and falls back to it for a deleted preset without rewriting the chat", async () => {
        const { runner, store } = build({ now: () => 99 });
        const own = createTranslatorPreset("Own", { prompt: "Own {{slot::content}}", maxResponse: 7 });
        const global = createTranslatorPreset("Global", { prompt: "Global {{slot::content}}", maxResponse: 8 });
        patch("translatorPresets", { items: [global, own], selectedId: global.id });
        // Another chat of the character, without a preset of its own, translates with the global one.
        store.applyChanges({
            chats: [
                group("other", null, [{ op: "create", chat: { name: "O", message: [m("o0", "other 0")] } as never }]),
            ],
        });
        chatBatch([{ op: "meta", set: { translatorPresetId: own.id }, unset: [] }]);

        const withOwn = await runner.translate(req("m0"));
        expect(withOwn).toMatchObject({
            ok: true,
            outcome: "applied",
            translation: { text: "번역", presetId: own.id },
        });
        expect(message("m0").translation).toMatchObject({ presetId: own.id, targetLanguage: "ko", translatedAt: 99 });
        expect(calls).toHaveLength(1);
        expect(calls[0].arg.formated).toEqual([{ role: "system", content: "Own text 0" }]);
        expect(calls[0].arg.maxTokens).toBe(7);

        const withGlobal = await runner.translate(req("o0", { chatId: "other" }));
        expect(withGlobal).toMatchObject({ ok: true, outcome: "applied", translation: { presetId: global.id } });
        expect(calls).toHaveLength(2);
        expect(calls[1].arg.formated).toEqual([{ role: "system", content: "Global other 0" }]);
        expect(calls[1].arg.maxTokens).toBe(8);

        // The chat's preset is deleted: the global selection, and the chat keeps naming the deleted one.
        patch("translatorPresets", { items: [global], selectedId: global.id });
        const fallback = await runner.translate(req("m1"));
        expect(fallback).toMatchObject({ ok: true, outcome: "applied", translation: { presetId: global.id } });
        expect(calls).toHaveLength(3);
        expect(calls[2].arg.formated).toEqual([{ role: "system", content: "Global text 1" }]);
        expect((readChat().data as unknown as { translatorPresetId?: string }).translatorPresetId).toBe(own.id);
        // The earlier translation stays fresh under the deleted preset's id.
        expect(await runner.translate(req("m0"))).toMatchObject({
            outcome: "fresh",
            translation: { presetId: own.id },
        });
        expect(calls).toHaveLength(3);
    });

    // Protected paragraphs share indexed anchors in one pipeline run. The source hash and
    // stored protected lines still describe the original message.
    const marked = (parts: string[]) => parts.map((text, i) => `<<SEG_${i}>>\n${text}\n<</SEG_${i}>>`).join("\n\n");
    const PARTS = "  one\ntwo \n\n{{img::pic}}\n{{raw::x}}\nthree\n";
    const partsPreset = (sendTextAsIs?: boolean) =>
        createTranslatorPreset("Parts", {
            id: "parts",
            steps: [
                { prompt: "A {{slot::content}}", outputKey: "draft" },
                { prompt: "B {{slot::prev}} [{{slot::out::draft}}]" },
            ],
            sendTextAsIs,
        });
    /** Selects the two-step `parts` preset and appends message `p` holding `PARTS` to chat `k`. */
    function usePartsPreset(sendTextAsIs?: boolean) {
        patch("translatorPresets", { items: [partsPreset(sendTextAsIs)], selectedId: "parts" });
        chatBatch([{ op: "append", messages: [m("p", PARTS, "char")], anchor: { end: true } }]);
    }
    const contents = () => calls.map((call) => call.arg.formated[0].content);

    it("batches protected paragraphs through both pipeline steps under one job id and reconstructs exact asset lines", async () => {
        const { runner } = build({ now: () => 7 });
        usePartsPreset();
        const outputs = [marked(["d1", "d2"]), `<think>reasoning</think>\n${marked([" f1 ", "f2"])}`];
        fake.answer = async () => ({ type: "success", result: outputs[calls.length - 1] });
        const text = "f1\n\n\n{{img::pic}}\n\n{{raw::x}}\nf2";
        expect(await runner.translate(req("p"))).toEqual({
            ok: true,
            outcome: "applied",
            translation: {
                text,
                sourceHash: translationSourceHash(PARTS),
                presetId: "parts",
                targetLanguage: "ko",
                translatedAt: 7,
            },
        });
        // Step two receives the whole indexed draft in both output slots.
        expect(contents()).toEqual([`A ${marked(["one\ntwo", "three"])}`, `B ${outputs[0]} [${outputs[0]}]`]);
        expect(new Set(calls.map((call) => call.jobId)).size).toBe(1);
        expect(message("p").translation?.text).toBe(text);
        expect(runner.workingCount()).toBe(0);

        // A source of protected lines alone stores them trimmed, without a request.
        chatBatch([{ op: "append", messages: [m("q", "\n{{img::a}}\n{{img::b}}\n", "char")], anchor: { end: true } }]);
        expect(await runner.translate(req("q"))).toMatchObject({
            outcome: "applied",
            translation: {
                text: "{{img::a}}\n\n{{img::b}}",
                sourceHash: translationSourceHash("\n{{img::a}}\n{{img::b}}\n"),
            },
        });
        expect(calls).toHaveLength(2);
    });

    it("sends the whole source in one run with Send Text As-Is and stores the reply as it is, untrimmed", async () => {
        const { runner } = build();
        usePartsPreset(true);
        const reply = "  f\n\n{{img::pic}}\n  ";
        fake.answer = async () => ({ type: "success", result: calls.length === 1 ? "d" : reply });
        expect(await runner.translate(req("p"))).toMatchObject({
            ok: true,
            outcome: "applied",
            translation: { text: reply, presetId: "parts", sourceHash: translationSourceHash(PARTS) },
        });
        expect(contents()).toEqual([`A ${PARTS}`, "B d [d]"]);
        expect(message("p").translation?.text).toBe(reply);
        // The flag is read from the stored preset: off again, the next run uses indexed paragraphs.
        patch("translatorPresets", { items: [partsPreset()], selectedId: "parts" });
        fake.answer = async () => ({ type: "success", result: marked(["x", "x"]) });
        expect(await runner.translate(req("p", { force: true }))).toMatchObject({
            outcome: "applied",
            translation: { text: "x\n\n\n{{img::pic}}\n\n{{raw::x}}\nx" },
        });
        expect(calls).toHaveLength(4);
    });

    it("a fallback paragraph failure or expired deadline discards the invalid batch and stores nothing", async () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        const { runner } = build();
        usePartsPreset();
        fake.answer = async () =>
            calls.length === 3
                ? { type: "fail", result: "fallback failed", noRetry: true }
                : { type: "success", result: "ok" };
        expect(await runner.translate(req("p"))).toEqual({ ok: false, status: 502, error: "fallback failed" });
        expect(calls).toHaveLength(3);
        expect(message("p").translation).toBeUndefined();
        expect(runner.workingCount()).toBe(0);

        calls.length = 0;
        const pending = pendingAnswers();
        const start = Date.now();
        const result = runner.translate(req("p"));
        await until(() => pending.length === 1);
        pending[0].resolve({ type: "success", result: "d1" });
        await until(() => pending.length === 2);
        pending[1].resolve({ type: "success", result: "f1" });
        await until(() => pending.length === 3);
        // The invalid batch is done; the shared deadline expires during the first fallback paragraph.
        vi.setSystemTime(start + TRANSLATION_DEADLINE_MS);
        pending[2].resolve({ type: "success", result: "d2" });
        expect(await result).toEqual({ ok: false, status: 504, error: "The translation took too long" });
        expect(calls).toHaveLength(3);
        expect(calls[2].signal.aborted).toBe(true);
        await until(() => runner.workingCount() === 0);
        expect(message("p").translation).toBeUndefined();
    });

    it("puts only as many paragraphs into a group as the response size of the last step that runs lets in", async () => {
        const { runner } = build();
        const steps = [
            { prompt: "A {{slot::content}}", maxResponse: 5000 },
            { prompt: "B {{slot::prev}}", maxResponse: 100 },
            { prompt: "C {{slot::prev}}", maxResponse: 5000, enabled: false },
        ];
        patch("translatorPresets", { items: [createTranslatorPreset("Sized", { id: "s", steps })], selectedId: "s" });
        const [a, b, c] = ["a", "b", "c"].map((letter) => letter.repeat(35));
        chatBatch([{ op: "append", messages: [m("q", [a, b, c].join("\n\n"), "char")], anchor: { end: true } }]);
        fake.answer = async ({ arg }) => ({ type: "success", result: (arg.formated[0].content as string).slice(2) });
        expect(await runner.translate(req("q"))).toMatchObject({
            outcome: "applied",
            translation: { text: [a, b, c].join("\n\n") },
        });
        expect(contents()).toEqual([`A ${marked([a, b])}`, `B ${marked([a, b])}`, `A ${c}`, `B ${c}`]);
    });

    it.each([
        ["first", 1],
        ["last", 2],
    ])("uses nothing of a group that was cut off in its third paragraph in the %s step", async (_label, cutStep) => {
        const { runner } = build();
        usePartsPreset();
        const source = ["one", "two", "three"];
        const text = (parts: string[]) => parts.join("\n{{img::pic}}\n");
        chatBatch([{ op: "append", messages: [m("q", text(source), "char")], anchor: { end: true } }]);
        const draft = marked(["d1", "d2", "d3"]);
        const whole = cutStep === 1 ? [] : [draft];
        const outputs = [...whole, `${marked(["x1", "x2"])}\n\n<<SEG_2>>\nx`, "d1", "f1", "d2", "f2", "d3", "f3"];
        fake.answer = async () => ({
            type: "success",
            result: outputs[calls.length - 1],
            ...(calls.length === cutStep ? { endReason: "length" } : {}),
        });
        expect(await runner.translate(req("q"))).toMatchObject({
            outcome: "applied",
            translation: { text: text(["f1", "f2", "f3"]) },
        });
        expect(contents()).toEqual([
            `A ${marked(source)}`,
            ...whole.map(() => `B ${draft} [${draft}]`),
            "A one",
            "B d1 [d1]",
            "A two",
            "B d2 [d2]",
            "A three",
            "B d3 [d3]",
        ]);
    });

    it.each([
        ["in its first paragraph", { type: "success", result: "<<SEG_0>>\nd" }],
        ["in its reasoning", { type: "success", result: `<think>${marked(["d1", "d2"])}` }],
        // The Responses API fails an answer without any text by itself.
        ["before any text", { type: "fail", result: "max_output_tokens", noRetry: true }],
    ] as const)("translates every paragraph of a group that was cut off %s", async (_label, cut) => {
        const { runner } = build();
        usePartsPreset();
        const outputs = ["", "d1", "f1", "d2", "f2"];
        fake.answer = async () =>
            calls.length === 1
                ? { ...cut, endReason: "length" }
                : { type: "success", result: outputs[calls.length - 1] };
        expect(await runner.translate(req("p"))).toMatchObject({
            outcome: "applied",
            translation: { text: "f1\n\n\n{{img::pic}}\n\n{{raw::x}}\nf2" },
        });
        expect(contents()).toEqual([
            `A ${marked(["one\ntwo", "three"])}`,
            "A one\ntwo",
            "B d1 [d1]",
            "A three",
            "B d2 [d2]",
        ]);
    });

    it("translates a group with one request per step when the first step's notes on it were cut off", async () => {
        const { runner } = build();
        const steps = [
            { prompt: "Notes {{slot::content}}", outputKey: "notes" },
            { prompt: "Translate {{slot::content}} with {{slot::out::notes}}" },
        ];
        patch("translatorPresets", { items: [createTranslatorPreset("Notes", { id: "n", steps })], selectedId: "n" });
        const source = ["one", "two", "three"];
        chatBatch([{ op: "append", messages: [m("q", source.join("\n\n"), "char")], anchor: { end: true } }]);
        fake.answer = async ({ arg }) => {
            const prompt = arg.formated[0].content as string;
            const text = /^Translate ([^]*) with /.exec(prompt)?.[1];
            if (text !== undefined) return { type: "success", result: text.toUpperCase() };
            return { type: "success", result: "Names: Ir", ...(prompt.includes("<<") ? { endReason: "length" } : {}) };
        };
        expect(await runner.translate(req("q"))).toMatchObject({
            outcome: "applied",
            translation: { text: "ONE\n\nTWO\n\nTHREE" },
        });
        expect(contents()).toEqual([`Notes ${marked(source)}`, `Translate ${marked(source)} with Names: Ir`]);
    });

    it("ends the run at a single paragraph that is cut off, names the step, and keeps the stored translation", async () => {
        const { runner } = build();
        usePartsPreset();
        fake.answer = async () => ({ type: "success", result: marked(["old", "old"]) });
        await runner.translate(req("p"));
        const stored = message("p").translation;
        expect(stored?.text).toContain("old");

        // The Responses API fails an answer without any text by itself, with a text that names no setting.
        for (const failed of [{ type: "success" }, { type: "fail", noRetry: true }] as const) {
            for (const cutStep of [1, 2]) {
                calls.length = 0;
                // The group is cut off, then its second paragraph alone.
                const outputs = [marked(["d1"]), "d1", "f1", "d2", "f2"];
                fake.answer = async () => {
                    if (calls.length === 3 + cutStep) return { ...failed, result: "Half a sen", endReason: "length" };
                    const result = outputs[calls.length - 1];
                    return { type: "success", result, ...(calls.length === 1 ? { endReason: "length" } : {}) };
                };
                expect(await runner.translate(req("p", { force: true }))).toEqual({
                    ok: false,
                    status: 502,
                    error: expect.stringContaining(
                        `Raise "Translation Response Size" of the step "Step ${cutStep}" in the translator preset.`,
                    ),
                });
                expect(calls).toHaveLength(3 + cutStep);
                expect(message("p").translation).toEqual(stored);
            }
        }
    });

    it("the automatic hand-off translates in the preset's mode too: indexed paragraphs by default, the whole reply as it is with Send Text As-Is", async () => {
        const { runner } = build();
        enableAutoTranslation();
        chatBatch([
            { op: "setText", id: "r1", text: "reply one\n\nmore" },
            { op: "setText", id: "r2", text: "reply two\n\nmore" },
        ]);
        const pending = pendingAnswers();
        expect(runner.handOff(target(), ["r1"])).toEqual(["r1"]);
        await until(() => pending.length === 1);
        expect(calls[0].arg.formated.at(-1)).toEqual({ role: "user", content: marked(["reply one", "more"]) });
        pending[0].resolve({ type: "success", result: marked(["하나", " 더 "]) });
        await until(() => runner.runningCount() === 0);
        expect(message("r1").translation).toMatchObject({
            text: "하나\n\n더",
            sourceHash: translationSourceHash("reply one\n\nmore"),
        });

        const asIs = createTranslatorPreset("As-Is", { id: "asis", prompt: "T {{slot::content}}", sendTextAsIs: true });
        patch("translatorPresets", { items: [asIs], selectedId: "asis" });
        expect(runner.handOff(target(), ["r2"])).toEqual(["r2"]);
        await until(() => pending.length === 2);
        expect(calls[1].arg.formated).toEqual([{ role: "system", content: "T reply two\n\nmore" }]);
        pending[1].resolve({ type: "success", result: " 둘 " });
        await until(() => runner.runningCount() === 0);
        expect(message("r2").translation).toMatchObject({ text: " 둘 ", presetId: "asis" });
        expect(calls).toHaveLength(2);
        await until(() => runner.workingCount() === 0);
    });

    it("translates a reply around its own reasoning blocks: they stay out of the requests and as they are in the stored text", async () => {
        const { runner } = build();
        const reasoning = "<Thoughts>\nplan\n\nmore plan\n</Thoughts>";
        chatBatch([{ op: "append", messages: [m("x", `${reasoning}\n\nHello`, "char")], anchor: { end: true } }]);
        // The model gives back everything it was sent, tags included, after reasoning of its own.
        fake.answer = async (spec) => ({
            type: "success",
            result: `<think>mine</think>\n${spec.arg.formated.at(-1)!.content}`.replace("Hello", "안녕"),
        });
        expect(await runner.translate(req("x"))).toMatchObject({
            ok: true,
            outcome: "applied",
            translation: { text: `${reasoning}\n\n안녕` },
        });
        expect(message("x").translation?.text).toBe(`${reasoning}\n\n안녕`);
        expect(calls.map((call) => call.arg.formated.at(-1)?.content)).toEqual(["Hello"]);
    });

    // A preset on Exclude Chain-of-Thought strips the reasoning blocks from the whole source once,
    // before the As-Is run or the line cut, and from each history entry's source and fresh
    // translation after the freshness check; a source left blank stores an empty translation without
    // a request or a count; `sourceHash` stays the stored text's.
    /** A non-idempotent text: one strip leaves `<think>secret</think>visible`. */
    const NONIDEM = "<thi<think>x</think>nk>secret</think>visible";
    const EX_STEPS = [
        { prompt: "A {{slot::content}}", outputKey: "draft" },
        { prompt: "B {{slot::prev}} [{{slot::out::draft}}]" },
    ];
    /** Selects an `ex` preset of `steps` on Exclude Chain-of-Thought (and Send Text As-Is when asked). */
    function useExcludePreset(
        steps: NonNullable<Parameters<typeof createTranslatorPreset>[1]>["steps"],
        sendTextAsIs?: boolean,
    ) {
        patch("translatorPresets", {
            items: [createTranslatorPreset("Ex", { id: "ex", steps, sendTextAsIs, excludeThoughts: true })],
            selectedId: "ex",
        });
    }

    it("strips the whole source exactly once before the line cut (a block spanning blank and asset lines leaves whole), joins a part's lines with newlines as before, and stores under the stored text's hash", async () => {
        const { runner } = build({ now: () => 9 });
        useExcludePreset(EX_STEPS);
        const raw = `${NONIDEM}\n<Thoughts>\nhidden\n\n{{img::h}}\n</Thoughts>\nfirst\nsecond\n\n{{img::pic}}\nthird`;
        chatBatch([{ op: "append", messages: [m("x", raw, "char")], anchor: { end: true } }]);
        fake.answer = async () => ({
            type: "success",
            result: calls.length === 1 ? marked(["d1", "d2", "d3"]) : marked(["o2", "o4", "o6"]),
        });
        expect(await runner.translate(req("x"))).toEqual({
            ok: true,
            outcome: "applied",
            translation: {
                text: "o2\n\no4\n\n\n{{img::pic}}\no6",
                sourceHash: translationSourceHash(raw),
                presetId: "ex",
                targetLanguage: "ko",
                translatedAt: 9,
            },
        });
        const draft = marked(["d1", "d2", "d3"]);
        expect(contents()).toEqual([
            `A ${marked(["<think>secret</think>visible", "first\nsecond", "third"])}`,
            `B ${draft} [${draft}]`,
        ]);
        expect(new Set(calls.map((call) => call.jobId)).size).toBe(1);
        expect(message("x").translation?.text).toBe("o2\n\no4\n\n\n{{img::pic}}\no6");
        expect(runner.workingCount()).toBe(0);

        // The flag is read from the stored preset: without it the source's blocks stay in the stored text,
        // and the text around them is sent.
        patch("translatorPresets", {
            items: [createTranslatorPreset("Ex", { id: "ex", steps: EX_STEPS })],
            selectedId: "ex",
        });
        calls.length = 0;
        fake.answer = async () => ({
            type: "success",
            result: calls.length === 1 ? marked(["d1", "d2", "d3", "d4"]) : marked(["o1", "o2", "o3", "o4"]),
        });
        expect(await runner.translate(req("x", { force: true }))).toMatchObject({
            ok: true,
            outcome: "applied",
            translation: {
                text: "o1<think>x</think>o2\n<Thoughts>\nhidden\n\n{{img::h}}\n</Thoughts>\no3\n\n\n{{img::pic}}\no4",
            },
        });
        expect(contents()).toHaveLength(2);
        expect(contents()[0]).toBe(`A ${marked(["<thi", "nk>secret</think>visible", "first\nsecond", "third"])}`);
    });

    it("with Send Text As-Is sends the stripped source whole and trimmed in one run and stores the reply as it is; a source without an opening tag goes as it is", async () => {
        const { runner } = build();
        useExcludePreset(EX_STEPS, true);
        const raw = "  <think>\nhidden\n</think>  Hello\n\n{{img::pic}}  ";
        chatBatch([
            {
                op: "append",
                messages: [m("x", raw, "char"), m("y", "  plain </think> ", "char")],
                anchor: { end: true },
            },
        ]);
        fake.answer = async () => ({ type: "success", result: calls.length === 1 ? "d" : " r " });
        expect(await runner.translate(req("x"))).toMatchObject({
            ok: true,
            outcome: "applied",
            translation: { text: " r ", sourceHash: translationSourceHash(raw), presetId: "ex" },
        });
        expect(contents()).toEqual(["A Hello\n\n{{img::pic}}", "B d [d]"]);
        expect(await runner.translate(req("y"))).toMatchObject({ ok: true, outcome: "applied" });
        expect(contents()[2]).toBe("A   plain </think> ");
        expect(runner.workingCount()).toBe(0);
    });

    it("a source the strip leaves blank stores an empty translation under the stored text's hash (a forced run replacing the old one), without a request or a history count; one left with protected lines alone stores them without a request", async () => {
        const { runner } = build({ now: () => 3 });
        useExcludePreset([{ prompt: "A[{{slot::history::10}}] {{slot::content}}" }]);
        const only = "<Thoughts>\nonly\n</Thoughts>\n";
        chatBatch([
            {
                op: "append",
                messages: [
                    { ...m("o", only, "char"), translation: tr("old", only) },
                    m("p", "<think>x</think>\n{{img::a}}\n<think>y</think>", "char"),
                ],
                anchor: { end: true },
            },
        ]);
        expect(await runner.translate(req("o", { force: true }))).toEqual({
            ok: true,
            outcome: "applied",
            translation: {
                text: "",
                sourceHash: translationSourceHash(only),
                presetId: "ex",
                targetLanguage: "ko",
                translatedAt: 3,
            },
        });
        expect(message("o").translation?.text).toBe("");
        // Fresh now: an unforced request runs nothing more.
        expect(await runner.translate(req("o"))).toMatchObject({ ok: true, outcome: "fresh" });
        expect(await runner.translate(req("p"))).toMatchObject({
            ok: true,
            outcome: "applied",
            translation: {
                text: "{{img::a}}",
                sourceHash: translationSourceHash("<think>x</think>\n{{img::a}}\n<think>y</think>"),
            },
        });
        expect(calls).toEqual([]);
        expect(counts).toEqual([]);
        expect(runner.workingCount()).toBe(0);
    });

    it("strips each history entry's source and fresh translation after the freshness check (a translation of the stripped text is stale), keeps an entry left empty, and counts the stripped blocks once for every part and step", async () => {
        const { runner } = build();
        useExcludePreset([
            { prompt: "A[{{slot::history::10}}] {{slot::content}}", outputKey: "draft" },
            { prompt: "B[{{slot::historytrans::10}}] {{slot::prev}}" },
        ]);
        chatBatch([
            {
                op: "append",
                messages: [
                    { ...m("cut", "cut here"), disabled: "allBefore" },
                    {
                        ...m("h0", "hello <think>hh</think>"),
                        translation: tr("안녕 <think>tt</think>", "hello <think>hh</think>"),
                    },
                    m("h1", "<think>only</think>", "char"),
                    { ...m("h2", "<think>s</think>stale"), translation: tr("오래", "stale") },
                    m("t", "<think>t</think>target\n\nsecond", "char"),
                ],
                anchor: { end: true },
            },
        ]);
        fake.answer = async () => ({
            type: "success",
            result: calls.length === 1 ? marked(["o1", "o3"]) : marked(["o2", "o4"]),
        });
        expect(await runner.translate(req("t"))).toMatchObject({
            ok: true,
            outcome: "applied",
            translation: { text: "o2\n\no4", sourceHash: translationSourceHash("<think>t</think>target\n\nsecond") },
        });
        const history = "user: hello\n\n---\n\nchar: \n\n---\n\nuser: stale\n\n---\n\n";
        const historyTrans = "user: 안녕\n\n---\n\nchar: \n\n---\n\nuser: \n\n---\n\n";
        expect(contents()).toEqual([
            `A[${history}] ${marked(["target", "second"])}`,
            `B[${historyTrans}] ${marked(["o1", "o3"])}`,
        ]);
        expect(counts.map((entry) => entry.text)).toEqual([
            "user: stale\n\n---\n\n",
            "user: \n\n---\n\n",
            "char: \n\n---\n\n",
            "char: \n\n---\n\n",
            "user: hello\n\n---\n\n",
            "user: 안녕\n\n---\n\n",
        ]);
        expect(runner.workingCount()).toBe(0);
    });

    // The history slots. The runner builds the history of the message from the run's chat copy once,
    // when the first pipeline run starts, with `tokens` in the main model's scope, and hands it to
    // every part and step in both modes; a text that sends nothing counts nothing. Each count yields
    // a turn and checks the run before and after it, so a run ended during a held count settles its
    // callers at once, stays counted until the count settles, and then neither counts, requests, nor
    // writes; a tokenizer failure is an unexpected failure (500).
    const HISTORY_STEPS = [
        { prompt: "A[{{slot::history::10}}] {{slot::content}}", outputKey: "draft" },
        {
            prompt: "B[{{slot::historytrans::10}}] {{slot::prev}}",
            model: { mode: "profile", profileId: "profile-b" } as const,
        },
    ];
    /** Selects a `hist` preset of `steps`. */
    function useHistoryPreset(
        steps: NonNullable<Parameters<typeof createTranslatorPreset>[1]>["steps"],
        sendTextAsIs?: boolean,
    ) {
        patch("translatorPresets", {
            items: [createTranslatorPreset("Hist", { id: "hist", steps, sendTextAsIs })],
            selectedId: "hist",
        });
    }
    /**
     * Appends to chat `k`: an `allBefore` row, `h0` (translated), a comment, `h2` (raw CBS, no
     * translation), a disabled row, the target `t` ("target\n\nsecond"), and a row after it.
     */
    function appendHistoryRows() {
        chatBatch([
            {
                op: "append",
                messages: [
                    { ...m("cut", "cut here"), disabled: "allBefore" },
                    { ...m("h0", "hello"), translation: tr("안녕", "hello") },
                    { ...m("h1", "a comment", "char"), isComment: true },
                    m("h2", "world {{char}}", "char"),
                    { ...m("h3", "off"), disabled: true },
                    m("t", "target\n\nsecond", "char"),
                    m("after", "later"),
                ],
                anchor: { end: true },
            },
        ]);
    }
    const HISTORY = "user: hello\n\n---\n\nchar: world {{char}}\n\n---\n\n";
    const HISTORY_TRANS = "user: 안녕\n\n---\n\nchar: \n\n---\n\n";
    const BLOCKS = [
        "char: world {{char}}\n\n---\n\n",
        "char: \n\n---\n\n",
        "user: hello\n\n---\n\n",
        "user: 안녕\n\n---\n\n",
    ];

    it("leaves comments and hidden keys out of the source and the history; a comment alone needs no request", async () => {
        const { runner } = build();
        useHistoryPreset([{ prompt: "A[{{slot::history::10}}] {{slot::content}}" }], true);
        const data = "Hi{{hidden_key::dragon}} there{{comment::note to self}}.";
        chatBatch([
            {
                op: "append",
                messages: [
                    { ...m("cut", "cut here"), disabled: "allBefore" },
                    m("h", "hello{{comment::earlier note}}", "char"),
                    m("t", data),
                    m("only", "{{comment::note to self}}"),
                ],
                anchor: { end: true },
            },
        ]);
        expect(await runner.translate(req("t"))).toMatchObject({
            outcome: "applied",
            translation: { sourceHash: translationSourceHash(data) },
        });
        expect(await runner.translate(req("only"))).toMatchObject({ outcome: "applied", translation: { text: "" } });
        expect(contents()).toEqual(["A[char: hello\n\n---\n\n] Hi there."]);
    });

    /** A `tokens.count` whose first call stays pending until the test settles it; the rest count characters. */
    function holdFirstCount() {
        const held = deferred<number>();
        let first = true;
        fake.count = async (text) => {
            if (first) {
                first = false;
                return held.promise;
            }
            return text.length;
        };
        return held;
    }

    it("fills the history slots from the run's chat copy, built once for every part and step in the main model's token scope, in both modes", async () => {
        const { runner, store } = build({ now: () => 5 });
        appendHistoryRows();
        useHistoryPreset(HISTORY_STEPS);
        const profiles = single("modelProfiles");
        store.applyChanges({
            ops: [
                {
                    kind: kindOf("modelProfiles"),
                    id: "main",
                    baseRevision: profiles.revision,
                    data: [
                        ...profiles.data,
                        { ...profiles.data[0], id: "profile-b", name: "B", modelId: "other-model" },
                    ],
                },
            ],
        });
        fake.answer = async () => ({
            type: "success",
            result: calls.length === 1 ? marked(["out1", "out3"]) : marked(["out2", "out4"]),
        });

        expect(await runner.translate(req("t"))).toEqual({
            ok: true,
            outcome: "applied",
            translation: {
                text: "out2\n\nout4",
                sourceHash: translationSourceHash("target\n\nsecond"),
                presetId: "hist",
                targetLanguage: "ko",
                translatedAt: 5,
            },
        });
        // Both batched steps share the same history: sources in A, translations in B.
        expect(contents()).toEqual([
            `A[${HISTORY}] ${marked(["target", "second"])}`,
            `B[${HISTORY_TRANS}] ${marked(["out1", "out3"])}`,
        ]);
        // Two entries, two blocks each, counted once for the whole run, in the main model's scope,
        // although step B runs on another profile.
        expect(counts.map((entry) => entry.text)).toEqual(BLOCKS);
        expect(calls[1].arg.profileId).toBe("profile-b");
        for (const entry of counts) {
            expect(entry.scope).toEqual(calls[0].tokenScope);
            expect(entry.scope.aiModel).toBe(profiles.data[0].modelId);
            expect(entry.scope.aiModel).not.toBe("other-model");
        }
        expect(message("t").translation?.text).toBe("out2\n\nout4");
        expect(runner.workingCount()).toBe(0);

        // Send Text As-Is: one run over the whole source, the same history, built once again.
        calls.length = 0;
        counts.length = 0;
        useHistoryPreset(HISTORY_STEPS, true);
        fake.answer = async () => ({ type: "success", result: `out${calls.length}` });
        expect(await runner.translate(req("t", { force: true }))).toMatchObject({
            ok: true,
            outcome: "applied",
            translation: { text: "out2" },
        });
        expect(contents()).toEqual([`A[${HISTORY}] target\n\nsecond`, `B[${HISTORY_TRANS}] out1`]);
        expect(counts.map((entry) => entry.text)).toEqual(BLOCKS);
        expect(runner.workingCount()).toBe(0);
    });

    it("counts nothing for a prompt without a valid history slot (an invalid count fills in empty), for a protected-only text, or for a disabled step's slot", async () => {
        const { runner } = build();
        appendHistoryRows();
        fake.answer = async () => ({ type: "success", result: marked(["target", "second"]) });
        useHistoryPreset([
            { prompt: "X[{{slot::history::0}}][{{slot::history}}][{{slot::historytrans::51}}] {{slot::content}}" },
        ]);
        expect(await runner.translate(req("t"))).toMatchObject({ ok: true, outcome: "applied" });
        expect(contents()).toEqual([`X[][{{slot::history}}][] ${marked(["target", "second"])}`]);
        expect(counts).toEqual([]);

        // A protected-only text with a history prompt: no part is sent, so nothing is counted.
        useHistoryPreset(HISTORY_STEPS);
        chatBatch([{ op: "append", messages: [m("q", "\n{{img::a}}\n", "char")], anchor: { end: true } }]);
        expect(await runner.translate(req("q"))).toMatchObject({
            ok: true,
            outcome: "applied",
            translation: { text: "{{img::a}}" },
        });
        expect(counts).toEqual([]);
        expect(calls).toHaveLength(1);

        // A history slot in a step that does not run is not counted.
        useHistoryPreset([{ prompt: "Y {{slot::content}}" }, { prompt: "{{slot::history::3}}", enabled: false }]);
        expect(await runner.translate(req("t", { force: true }))).toMatchObject({ ok: true, outcome: "applied" });
        expect(contents().at(-1)).toBe(`Y ${marked(["target", "second"])}`);
        expect(counts).toEqual([]);
    });

    it("trims the oldest whole entries to translatorHistoryMaxTokens as stored, charging both blocks; a budget at or below 0 is stored as 2048", async () => {
        const { runner } = build();
        appendHistoryRows();
        useHistoryPreset([{ prompt: "A[{{slot::history::10}}|{{slot::historytrans::10}}] {{slot::content}}" }], true);
        // The entries cost 18 + 15 = 33 and 27 + 13 = 40 (one token per character, the empty
        // translation block included): a budget of exactly 40 keeps the newest entry alone.
        patch("memoryTranslateMedia", { translatorHistoryMaxTokens: 40 });
        expect(await runner.translate(req("t"))).toMatchObject({ ok: true, outcome: "applied" });
        expect(contents()).toEqual(["A[char: world {{char}}\n\n---\n\n|char: \n\n---\n\n] target\n\nsecond"]);
        expect(counts.map((entry) => entry.text)).toEqual(BLOCKS);
        // One token less: the newest entry alone passes the budget, both slots are empty.
        patch("memoryTranslateMedia", { translatorHistoryMaxTokens: 39 });
        expect(await runner.translate(req("t", { force: true }))).toMatchObject({ ok: true, outcome: "applied" });
        expect(contents()[1]).toBe("A[|] target\n\nsecond");
        // The normalizer stores a value at or below 0 as the default, under which both entries fit.
        patch("memoryTranslateMedia", { translatorHistoryMaxTokens: 0 });
        expect(single("memoryTranslateMedia").data.translatorHistoryMaxTokens).toBe(2048);
        expect(await runner.translate(req("t", { force: true }))).toMatchObject({ ok: true, outcome: "applied" });
        expect(contents()[2]).toBe(`A[${HISTORY}|${HISTORY_TRANS}] target\n\nsecond`);
        expect(runner.workingCount()).toBe(0);
    });

    it("renders captured history even when history rows change during its token count", async () => {
        const { runner } = build();
        appendHistoryRows();
        useHistoryPreset([{ prompt: "A[{{slot::history::10}}] {{slot::content}}" }], true);
        const held = holdFirstCount();
        const result = runner.translate(req("t"));
        await until(() => counts.length === 1);
        expect(calls).toHaveLength(0);
        chatBatch([
            { op: "setText", id: "h0", text: "changed" },
            { op: "setText", id: "h2", text: "changed too" },
        ]);
        held.resolve(1);
        expect(await result).toMatchObject({ ok: true, outcome: "applied", translation: { text: "번역" } });
        expect(contents()).toEqual([`A[${HISTORY}] target\n\nsecond`]);
        expect(message("h0").data).toBe("changed");
        expect(message("t").translation?.text).toBe("번역");
    });

    it("stops counting and skips all model stages when the target source changes during a count", async () => {
        const { runner } = build();
        appendHistoryRows();
        useHistoryPreset(
            [{ prompt: "A[{{slot::history::10}}] {{slot::content}}" }, { prompt: "Polish {{slot::prev}}" }],
            true,
        );
        const previous = tr("saved translation", "target\n\nsecond");
        chatBatch([{ op: "setTranslation", id: "t", translation: previous }]);
        const held = holdFirstCount();
        const run = runner.translate(req("t", { force: true }));
        await until(() => counts.length === 1);
        chatBatch([{ op: "setText", id: "t", text: "target edited" }]);
        held.resolve(1);
        expect(await run).toEqual({ ok: true, outcome: "ignored", translation: null });
        await until(() => runner.workingCount() === 0);
        expect(counts).toHaveLength(1);
        expect(calls).toHaveLength(0);
        expect(message("t").translation).toEqual(previous);
    });

    it("a count held past the deadline: the callers settle 504 at once, the work stays counted, and the late count brings no further count, request, or write", async () => {
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        const { runner } = build();
        appendHistoryRows();
        useHistoryPreset([{ prompt: "A[{{slot::history::10}}] {{slot::content}}" }], true);
        const held = holdFirstCount();
        const result = runner.translate(req("t"));
        await until(() => counts.length === 1);
        expect(runner.runningCount()).toBe(1);
        vi.advanceTimersByTime(TRANSLATION_DEADLINE_MS);
        expect(await result).toEqual({ ok: false, status: 504, error: "The translation took too long" });
        expect(runner.runningCount()).toBe(0);
        expect(runner.workingCount()).toBe(1);
        held.resolve(1);
        await until(() => runner.workingCount() === 0);
        expect(counts).toHaveLength(1);
        expect(calls).toHaveLength(0);
        expect(message("t").translation).toBeUndefined();
    });

    it("the deadline read from the clock during a held count: 504 once the count settles, nothing requested or written", async () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        const { runner } = build();
        appendHistoryRows();
        useHistoryPreset([{ prompt: "A[{{slot::history::10}}] {{slot::content}}" }], true);
        const held = holdFirstCount();
        const result = runner.translate(req("t"));
        await until(() => counts.length === 1);
        vi.setSystemTime(Date.now() + TRANSLATION_DEADLINE_MS);
        held.resolve(1);
        expect(await result).toEqual({ ok: false, status: 504, error: "The translation took too long" });
        await until(() => runner.workingCount() === 0);
        expect(counts).toHaveLength(1);
        expect(calls).toHaveLength(0);
        expect(message("t").translation).toBeUndefined();
    });

    it("maintenance and shutdown during a held count settle the callers 503 at once; a late rejection or resolution counts, requests, and writes nothing more", async () => {
        const { runner } = build();
        appendHistoryRows();
        useHistoryPreset([{ prompt: "A[{{slot::history::10}}] {{slot::content}}" }], true);
        const held = holdFirstCount();
        const result = runner.translate(req("t"));
        await until(() => counts.length === 1);
        runner.pause("The server data is being replaced");
        expect(await result).toEqual({ ok: false, status: 503, error: "The server data is being replaced" });
        expect(runner.runningCount()).toBe(0);
        expect(runner.workingCount()).toBe(1);
        held.reject(new Error("the count failed late"));
        await until(() => runner.workingCount() === 0);
        expect(counts).toHaveLength(1);
        expect(calls).toHaveLength(0);
        expect(message("t").translation).toBeUndefined();
        runner.resume();

        counts.length = 0;
        const again = holdFirstCount();
        const second = runner.translate(req("t"));
        await until(() => counts.length === 1);
        runner.beginShutdown();
        expect(await second).toEqual({ ok: false, status: 503, error: "The server is shutting down" });
        expect(runner.workingCount()).toBe(1);
        again.resolve(1);
        await runner.drain();
        expect(runner.workingCount()).toBe(0);
        expect(counts).toHaveLength(1);
        expect(calls).toHaveLength(0);
        expect(message("t").translation).toBeUndefined();
    });

    it("a tokenizer failure is an unexpected failure: 500 with only the error name logged, nothing requested or written; the next run counts again", async () => {
        const { runner } = build();
        appendHistoryRows();
        useHistoryPreset(HISTORY_STEPS);
        const logged = vi.spyOn(console, "error").mockImplementation(() => {});
        fake.count = async () => {
            throw new Error("tokenizer exploded with details");
        };
        expect(await runner.translate(req("t"))).toEqual({ ok: false, status: 500, error: "The translation failed" });
        expect(logged).toHaveBeenCalledWith("[translate] unexpected failure:", "Error");
        expect(logged.mock.calls.flat().join(" ")).not.toContain("exploded");
        logged.mockRestore();
        expect(counts).toHaveLength(1);
        expect(calls).toHaveLength(0);
        expect(message("t").translation).toBeUndefined();
        expect(runner.runningCount()).toBe(0);
        expect(runner.workingCount()).toBe(0);

        fake.count = async (text) => text.length;
        expect(await runner.translate(req("t"))).toMatchObject({ ok: true, outcome: "applied" });
        expect(counts).toHaveLength(5);
        expect(contents()[0]).toBe(`A[${HISTORY}] ${marked(["target", "second"])}`);
    });
});
