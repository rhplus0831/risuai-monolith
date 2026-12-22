// @vitest-environment happy-dom
import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { changeSelect } from "src/lib/UI/tests/changeSelect";
import { DEFAULT_DYNAMIC_COMPACTION_POLICY, DYNAMIC_COMPACTION_LIMITS } from "../../../../shared/dynamicCompaction.ts";
import { createHypaV3Preset } from "../../../../shared/hypaV3Presets.ts";
import { normalizeModelProfile } from "../../../../shared/presets.ts";
import type { StructuredMemorySettings } from "../../../../shared/structuredMemory.ts";
import { language } from "src/lang";
import { alertConfirm } from "src/ts/alert";
import { chatEntry, findChat, selectChat, setChatMeta } from "src/ts/storage/chatStore.svelte";
import { selectCharacter } from "src/ts/storage/selection.svelte";
import { authFetch } from "src/ts/storage/serverAuth";
import { setSubFallbackSlot } from "src/ts/storage/collectionStore.svelte";
import { activeModelPreset, settings } from "src/ts/storage/settingsViews.svelte";
import { installFlatDatabaseWithChats } from "src/ts/storage/tests/installFlatDatabase";
import MemorySettings from "./MemorySettings.svelte";

const picker = vi.hoisted(() => vi.fn<typeof import("src/ts/util").selectSingleFile>());
vi.mock("src/ts/util", async (importOriginal) => ({
    ...(await importOriginal<typeof import("src/ts/util")>()),
    selectSingleFile: picker,
}));

vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());
vi.mock("src/ts/storage/serverAuth", async () =>
    (await import("src/ts/storage/tests/serverAuthMock")).createServerAuthMock({
        authFetch: vi.fn(async (url, init) => {
            if (url !== "/api/tokens/count") throw new Error(`Unexpected request: ${url}`);
            return Response.json({ counts: JSON.parse(String(init?.body)).texts.map(() => 1) });
        }),
    }),
);

let instance: ReturnType<typeof mount>;
let target: HTMLDivElement;
const savedMemory = { summaries: [{ text: "Keep this", chatMemos: ["old"], isImportant: true }] };
const fields = "input:not(:disabled), select, textarea, [role=slider]";
const text = language.structuredMemory.settings;
const hypa = language.hypaV3Settings;
function selectWith(value: string) {
    const select = [...target.querySelectorAll("select")].find((entry) =>
        [...entry.options].some((option) => option.value === value),
    );
    expect(select, `Selector offering ${value}`).toBeDefined();
    return select!;
}
function stageSelect(stage: keyof typeof text.stageProfiles.stages) {
    const select = target.querySelector<HTMLSelectElement>(`#structured-memory-stage-${stage}`);
    expect(select, `Connection selector for ${stage}`).not.toBeNull();
    return select!;
}
const change = (control: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement, value: string) => {
    if (control instanceof HTMLSelectElement) {
        changeSelect(control, value);
    } else {
        control.value = value;
        control.dispatchEvent(new Event("input", { bubbles: true }));
    }
    flushSync();
};
function control(label: string): HTMLElement {
    const span = [...target.querySelectorAll("span")].find((s) => s.textContent?.trim() === label);
    expect(span, `Control for ${label}`).toBeDefined();
    const next = span!.nextElementSibling!;
    return (next.matches(fields) ? next : next.querySelector(fields)) as HTMLElement;
}
function mode(value: string) {
    const group = target.querySelector(`[aria-label="${hypa.budgetModeLabel}"]`)!;
    [...group.querySelectorAll("button")].find((b) => b.textContent?.trim() === value)!.click();
    flushSync();
}
function open() {
    instance = mount(MemorySettings, { target });
    flushSync();
}
beforeEach(() => {
    vi.useFakeTimers();
    const preset = createHypaV3Preset("First", { budgetMode: "tokens", structured: { cadence: "everyK" } }, "first");
    const second = createHypaV3Preset("Second", { budgetMode: "tokens", memoryBudgetTokens: 4321 }, "second");
    installFlatDatabaseWithChats({
        characters: [
            {
                chaId: "c",
                type: "character",
                name: "C",
                chats: ["k", "other"].map((id) => ({ id, message: [], hypaV3Data: structuredClone(savedMemory) })),
            },
        ],
        memoryAlgorithmType: "none",
        supaModelType: "subModel",
        hanuraiEnable: true,
        hypav2: true,
        hypaV3: true,
        hypaV3Presets: [preset, second],
        hypaV3PresetId: "first",
        aiModel: "gpt4o",
        maxContext: 20000,
        maxResponse: 1000,
    });
    selectCharacter(null);
    picker.mockReset();
    target = document.createElement("div");
    document.body.append(target);
});
afterEach(async () => {
    if (instance) await unmount(instance);
    target.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

it("shows the synced GPU embedding on a CPU-only tab without rewriting the selection", () => {
    vi.stubGlobal("navigator", {});
    settings.memoryTranslateMedia.hypaModel = "MiniLMGPU";
    open();
    const select = selectWith("MiniLM");
    expect(select.value).toBe("MiniLMGPU");
    expect(select.options[select.selectedIndex].disabled).toBe(true);
    expect(select.options[select.selectedIndex].textContent).toContain("MiniLM L6 v2");
    expect(select.options[select.selectedIndex].textContent).toContain("CPU");
    expect(settings.memoryTranslateMedia.hypaModel).toBe("MiniLMGPU");
    expect([...select.options].filter((option) => option.value.endsWith("GPU"))).toHaveLength(1);
    change(select, "MiniLM");
    expect(settings.memoryTranslateMedia.hypaModel).toBe("MiniLM");
    expect([...select.options].some((option) => option.value.endsWith("GPU"))).toBe(false);
});

it("keeps the GPU options selectable on tabs with WebGPU", () => {
    vi.stubGlobal("navigator", { gpu: {} });
    settings.memoryTranslateMedia.hypaModel = "MiniLMGPU";
    open();
    const select = selectWith("MiniLM");
    expect(select.value).toBe("MiniLMGPU");
    expect(select.options[select.selectedIndex].disabled).toBe(false);
    change(select, "nomicGPU");
    expect(settings.memoryTranslateMedia.hypaModel).toBe("nomicGPU");
});

it("hides legacy algorithm selectors and preserves every chat's HypaV3 data", () => {
    open();
    const optionValues = [...target.querySelectorAll("option")].map((option) => option.value);
    expect(optionValues).not.toContain("supaMemory");
    expect(optionValues).not.toContain("hypaV2");
    expect(optionValues).not.toContain("hanuraiMemory");
    for (const chatId of ["k", "other"]) expect(findChat({ chaId: "c", chatId })!.hypaV3Data).toEqual(savedMemory);
});

it("edits only consumed settings in the Structured Memory section and shares the preset's memory budget with HypaV3", async () => {
    open();
    const preset = () => settings.hypaV3Presets.items.find((p) => p.id === settings.hypaV3Presets.selectedId)!.settings;
    const kindBox = (label: string) =>
        [...target.querySelectorAll<HTMLInputElement>("input[type=checkbox]")].find((input) =>
            input.closest("label")?.textContent?.includes(label),
        )!;
    const checkbox = () => kindBox(language.preferDynamicSlot);
    const assertControls = (conditional: string | null) => {
        const allowed = [
            selectWith("first"),
            control(text.language),
            control(text.cadence),
            ...[
                "writerTemperature",
                "createConfidence",
                "pageCandidates",
                "heldAutoPromote",
                "patchBatchEvents",
                ...(preset().structured.rebuildCompactOlder
                    ? ["rebuildRecentTurns", "rebuildOlderMaxTurns", "rebuildOlderMaxTokens"]
                    : []),
                "relationshipStandingSoftChars",
                "relationshipStandingHardChars",
            ].map((field) => target.querySelector(`#structured-memory-${field}`)),
            kindBox(text.advancedWriter.patchFlushImportant),
            kindBox(text.advancedWriter.rebuildCompactOlder),
            ...(["patch", "compact", "chapter", "review"] as const).map(stageSelect),
            control(preset().budgetMode === "tokens" ? hypa.memoryBudgetTokensLabel : hypa.memoryTokensRatioLabel),
            control(text.windowTurns),
            control(text.flowEvents),
            control(text.flowKeyLineEvents),
            control(text.requiredCap),
            control(text.laneSplit),
            ...(preset().structured.laneSplit === "manual"
                ? [
                      control(text.flowTarget),
                      control(text.pagesTarget),
                      control(text.eventsTarget),
                      control(text.evidenceTarget),
                      control(text.threadsTarget),
                  ]
                : [
                      control(text.flowShare),
                      control(text.pagesShare),
                      control(text.eventsShare),
                      control(text.evidenceShare),
                      control(text.threadsShare),
                  ]),
            ...DYNAMIC_COMPACTION_LIMITS.flatMap((limit) => [
                ...target.querySelectorAll(`[data-dynamic-compaction="${limit}"] :is(select, input)`),
            ]),
            kindBox(language.dynamicCompaction.onCacheExpiry),
            control(text.instructions),
            kindBox(text.keyLineGuidance),
            kindBox(text.omitUserMessages),
            control(text.screeningRefusal),
            control(text.screeningFormat),
            kindBox(text.fineTuning),
            ...(preset().structured.fineTuning ? [control(text.analysisPrompt), control(text.patchPrompt)] : []),
            checkbox(),
            control(text.highlightMode),
            ...Object.values(text.highlightKinds).map(kindBox),
            ...(conditional ? [control(conditional)] : []),
            control(text.eventsPerGroup),
            control(text.threadReminderTurns),
            kindBox(text.chapterAuto),
        ];
        // Exhaustive editable controls: an unconsumed setting must not acquire an editor here.
        const hypaV3Section = [...target.querySelectorAll("h3")].find(
            (heading) => heading.textContent?.trim() === language.chatMemory.hypaV3,
        )!;
        // The HypaV3 section, then the embedding and lore controls, follow the Structured Memory section.
        const algorithmControls = [...target.querySelectorAll(fields)].filter(
            (node) => !!(node.compareDocumentPosition(hypaV3Section) & Node.DOCUMENT_POSITION_FOLLOWING),
        );
        expect(new Set(algorithmControls)).toEqual(new Set(allowed));
    };
    assertControls(text.cadenceTurns);
    change(control(text.laneSplit) as HTMLSelectElement, "manual");
    assertControls(text.cadenceTurns);
    change(control(text.language) as HTMLInputElement, "Korean");
    change(control(text.instructions) as HTMLTextAreaElement, "Remember promises.");
    for (const [label, value] of [
        [text.cadenceTurns, 4],
        [text.windowTurns, 3],
        [text.flowEvents, 2],
        [text.requiredCap, 900],
        [text.pagesTarget, 444],
        [text.eventsTarget, 111],
        [text.evidenceTarget, 222],
        [text.threadsTarget, 333],
    ] as const)
        change(control(label) as HTMLInputElement, String(value));
    const wasChecked = checkbox().checked;
    checkbox().click();
    flushSync();
    expect(settings.memoryTranslateMedia.preferDynamicSlot).toBe(!wasChecked);
    expect(preset().structured).toMatchObject({
        language: "Korean",
        instructions: "Remember promises.",
        cadence: "everyK",
        cadenceTurns: 4,
        windowTurns: 3,
        flowEvents: 2,
        requiredCap: 900,
        laneTargets: { pages: 444, events: 111, evidence: 222, threads: 333 },
    });
    change(control(hypa.memoryBudgetTokensLabel) as HTMLInputElement, "3456");
    change(control(text.cadence) as HTMLSelectElement, "tokens");
    assertControls(text.cadenceTokens);
    change(control(text.cadenceTokens) as HTMLInputElement, "789");
    expect(preset().structured.cadenceTokens).toBe(789);
    mode(hypa.budgetModeRatio);
    await vi.advanceTimersByTimeAsync(0);
    flushSync();
    assertControls(text.cadenceRatio);
    control(hypa.memoryTokensRatioLabel).dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }));
    flushSync();
    control(hypa.memoryTokensRatioLabel).dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
    );
    flushSync();
    expect(preset().memoryTokensRatio).toBe(0.01);
    control(text.cadenceRatio).dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }));
    flushSync();
    const ratio = control(text.cadenceRatio);
    ratio.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    flushSync();
    expect(preset().structured.cadenceRatio).toBe(0.02);
    for (const cadence of ["everyTurn", "manual"]) {
        change(control(text.cadence) as HTMLSelectElement, cadence);
        assertControls(null);
        expect(preset().structured.cadence).toBe(cadence);
    }
    preset().structured.fineTuning = true;
    flushSync();
    assertControls(null);
    change(control(text.analysisPrompt) as HTMLTextAreaElement, "<|im_start|>user<|im_sep|>Mine<|im_end|>");
    change(control(text.patchPrompt) as HTMLTextAreaElement, "<|im_start|>user<|im_sep|>Theirs<|im_end|>");
    expect(preset().structured).toMatchObject({
        analysisPrompt: "<|im_start|>user<|im_sep|>Mine<|im_end|>",
        patchPrompt: "<|im_start|>user<|im_sep|>Theirs<|im_end|>",
    });
    preset().structured.fineTuning = false;
    flushSync();
    assertControls(null);
    mode(hypa.budgetModeTokens);
    expect(preset().memoryBudgetTokens).toBe(3456);
    expect((control(hypa.memoryBudgetTokensLabel) as HTMLInputElement).value).toBe("3456");
    change(selectWith("first"), "second");
    expect(settings.hypaV3Presets.selectedId).toBe("second");
    expect((control(hypa.memoryBudgetTokensLabel) as HTMLInputElement).value).toBe("4321");
});

it.each([
    ["omitUserMessages", "omit-user-messages", "omitUserMessagesHelp", false],
    ["chapterAuto", "chapter-auto", "chapterAutoHelp", false],
] as const)("writes %s only in the selected preset when its checkbox is toggled", (key, attribute, help, initial) => {
    open();
    change(selectWith("first"), "second");
    const wrapper = target.querySelector(`[data-structured-memory-${attribute}]`);
    expect(wrapper?.textContent).toContain(text[key]);
    expect(target.querySelector(`[data-structured-memory-${attribute}-help]`)?.textContent).toContain(text[help]);
    const checkbox = wrapper!.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(checkbox.checked).toBe(initial);
    for (const expected of [!initial, initial]) {
        checkbox.click();
        flushSync();
        expect(settings.hypaV3Presets.items.find(({ id }) => id === "second")!.settings.structured[key]).toBe(expected);
        expect(settings.hypaV3Presets.items.find(({ id }) => id === "first")!.settings.structured[key]).toBe(initial);
    }
});

it("seeds fine-tuning only on the preset that requested defaults before a preset switch", async () => {
    let answer!: (response: Response) => void;
    let startRead!: () => void;
    const pending = new Promise<Response>((resolve) => (answer = resolve));
    const started = new Promise<void>((resolve) => (startRead = resolve));
    const fetch = vi.mocked(authFetch);
    const original = fetch.getMockImplementation()!;
    fetch.mockImplementation(async (url, init, options) => {
        if (url !== "/api/memory/structured/default-prompts") return original(url, init, options);
        startRead();
        return pending;
    });
    vi.mocked(alertConfirm).mockResolvedValueOnce(true);
    const defaults = {
        analysis: { frame: "Analysis frame", format: "", rules: "" },
        patch: { frame: "Patch frame", format: "", rules: "" },
    };
    try {
        open();
        target.querySelector<HTMLInputElement>("[data-structured-memory-prompts] input[type=checkbox]")!.click();
        await started;
        change(selectWith("first"), "second");
        expect(settings.hypaV3Presets.selectedId).toBe("second");
        answer(Response.json(defaults));
        await vi.advanceTimersByTimeAsync(0);
        const prompts = (id: string) =>
            settings.hypaV3Presets.items.find((entry) => entry.id === id)!.settings.structured;
        expect(prompts("second")).toMatchObject({ fineTuning: false, analysisPrompt: "", patchPrompt: "" });
        expect(prompts("first")).toMatchObject({
            fineTuning: true,
            analysisPrompt: defaults.analysis.frame,
            patchPrompt: defaults.patch.frame,
        });
    } finally {
        answer(Response.json(defaults));
        fetch.mockImplementation(original);
    }
});

it("enables key-line guidance in the selected preset when its checkbox is ticked", () => {
    open();
    change(selectWith("first"), "second");
    expect(settings.hypaV3Presets.selectedId).toBe("second");
    const wrapper = target.querySelector("[data-structured-memory-key-line-guidance]");
    expect(wrapper?.textContent).toContain(text.keyLineGuidance);
    expect(target.querySelector("[data-structured-memory-key-line-guidance-help]")?.textContent).toContain(
        text.keyLineGuidanceHelp,
    );
    const checkbox = wrapper!.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(checkbox.checked).toBe(false);
    checkbox.click();
    flushSync();
    expect(settings.hypaV3Presets.items.find(({ id }) => id === "second")!.settings.structured.keyLineGuidance).toBe(
        true,
    );
    expect(settings.hypaV3Presets.items.find(({ id }) => id === "first")!.settings.structured.keyLineGuidance).toBe(
        false,
    );
});

it("edits highlight modes, kinds and change grade and drops a stored retract kind on the first tick", () => {
    const preset = () => settings.hypaV3Presets.items.find((p) => p.id === "first")!.settings.structured;
    Object.assign(preset(), { highlightMode: "none", highlightKinds: ["retract"], highlightChangeGrade: 4 });
    open();
    const boxes = () =>
        [...target.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].filter((input) =>
            Object.values(text.highlightKinds).some((label) => input.closest("label")?.textContent?.includes(label)),
        );
    expect(boxes()).toHaveLength(0);
    const otherCheckboxes = target.querySelectorAll('input[type="checkbox"]').length;
    change(control(text.highlightMode) as HTMLSelectElement, "important");
    // Only the four offered kinds gain controls; a persisted retract has no checkbox.
    expect(target.querySelectorAll('input[type="checkbox"]')).toHaveLength(otherCheckboxes + 4);
    expect(preset().highlightMode).toBe("important");
    expect(boxes()).toHaveLength(4);
    expect(
        boxes()
            .map((input) => input.closest("label")!.textContent!.trim())
            .sort(),
    ).toEqual(Object.values(text.highlightKinds).sort());
    for (const kind of ["create", "contradiction", "delete", "change"] as const) {
        const input = boxes().find((input) =>
            input.closest("label")!.textContent!.includes(text.highlightKinds[kind]),
        )!;
        input.click();
        flushSync();
        expect(preset().highlightKinds).toContain(kind);
        expect(preset().highlightKinds).not.toContain("retract");
    }
    change(control(text.highlightChangeGrade) as HTMLInputElement, "5");
    expect(preset().highlightChangeGrade).toBe(5);
    boxes()
        .find((input) => input.closest("label")!.textContent!.includes(text.highlightKinds.change))!
        .click();
    flushSync();
    expect(preset().highlightKinds).toEqual(["create", "contradiction", "delete"]);
    expect(preset().highlightKinds).not.toContain("change");
    expect(target.textContent).not.toContain(text.highlightChangeGrade);
    change(control(text.highlightMode) as HTMLSelectElement, "all");
    expect(preset().highlightMode).toBe("all");
    expect(boxes()).toHaveLength(0);
    expect(preset().highlightKinds).toEqual(["create", "contradiction", "delete"]);
});

it("edits both screening lists by line while preserving a typed newline", () => {
    open();
    const screening = () => settings.hypaV3Presets.items[0].settings.structured.screening;
    for (const [label, key] of [
        [text.screeningRefusal, "refusal"],
        [text.screeningFormat, "format"],
    ] as const) {
        const input = control(label) as HTMLTextAreaElement;
        change(input, "First entry");
        change(input, input.value + "\n");
        expect(input.value).toBe("First entry\n");
        change(input, input.value + "Second entry\n\n   \nThird entry");
        input.dispatchEvent(new Event("change", { bubbles: true }));
        flushSync();
        expect(screening()[key]).toEqual(["First entry", "Second entry", "Third entry"]);
    }
    expect(screening()).toEqual({
        refusal: ["First entry", "Second entry", "Third entry"],
        format: ["First entry", "Second entry", "Third entry"],
    });
    change(control(text.screeningRefusal) as HTMLTextAreaElement, "\n  \n");
    control(text.screeningRefusal).dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();
    expect(screening().refusal).toEqual([]);
    expect(screening().format).toHaveLength(3);
});

it("retains earlier screening phrases when editing unrelated settings", () => {
    const preset = settings.hypaV3Presets.items[0].settings;
    const refusal = Array.from({ length: 65 }, (_, i) => `Phrase ${i}`);
    const format = ["x".repeat(257), "Last"];
    preset.structured.screening = { refusal, format };
    open();
    change(control(text.windowTurns) as HTMLInputElement, "5");
    expect(preset.structured.windowTurns).toBe(5);
    expect(preset.structured.screening).toEqual({ refusal, format });
    expect((control(text.screeningRefusal) as HTMLTextAreaElement).value).toBe(refusal.join("\n"));
    expect((control(text.screeningFormat) as HTMLTextAreaElement).value).toBe(format.join("\n"));
    expect(target.querySelectorAll('[data-structured-memory-screening] [role="alert"]')).toHaveLength(2);
    change(control(text.screeningFormat) as HTMLTextAreaElement, "Last");
    expect(preset.structured.screening).toEqual({ refusal, format: ["Last"] });
    expect(target.querySelectorAll('[data-structured-memory-screening] [role="alert"]')).toHaveLength(1);
});

it("keeps oversized screening drafts editable and the saved lists intact until corrected", () => {
    open();
    const screening = () => settings.hypaV3Presets.items[0].settings.structured.screening;
    const refusal = control(text.screeningRefusal) as HTMLTextAreaElement;
    const format = control(text.screeningFormat) as HTMLTextAreaElement;
    const invalid = "a".repeat(257);
    change(refusal, "Saved");
    change(refusal, invalid);
    change(format, "Other");
    expect(refusal.value).toBe(invalid);
    expect(screening()).toEqual({ refusal: ["Saved"], format: ["Other"] });
    expect(target.querySelector('[data-structured-memory-screening="refusal"] [role="alert"]')).not.toBeNull();
    change(refusal, "Corrected");
    expect(screening()).toEqual({ refusal: ["Corrected"], format: ["Other"] });
    expect(target.querySelector('[data-structured-memory-screening="refusal"] [role="alert"]')).toBeNull();
});

it("edits shares in auto and counts in manual, preserving both across switches", () => {
    open();
    const read = () => settings.hypaV3Presets.items.find(({ id }) => id === "first")!.settings.structured;
    const split = control(text.laneSplit) as HTMLSelectElement;
    const laneInputs = [
        [text.flowTarget, 2401],
        [text.pagesTarget, 0],
        [text.eventsTarget, 111],
        [text.evidenceTarget, 222],
        [text.threadsTarget, 333],
    ] as const;
    const shareInputs = [
        [text.flowShare, 25, 30],
        [text.pagesShare, 45, 100],
        [text.eventsShare, 15, 0],
        [text.evidenceShare, 10, 20],
        [text.threadsShare, 5, 7],
    ] as const;
    const visible = (label: string) =>
        [...target.querySelectorAll("span")].some((s) => s.textContent?.trim() === label);
    const assertAuto = (column: 1 | 2, total: number) => {
        expect(split.value).toBe("auto");
        for (const [label] of laneInputs) expect(visible(label)).toBe(false);
        for (const row of shareInputs) {
            const input = control(row[0]) as HTMLInputElement;
            expect(split.compareDocumentPosition(input) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
            expect([input.type, input.min, input.max, input.value]).toEqual([
                "number",
                "0",
                "100",
                String(row[column]),
            ]);
        }
        const shares = target.querySelector("[data-structured-memory-lane-shares]")!;
        expect(shares.textContent).toBe(total > 100 ? text.laneSharesOver(total) : text.laneSharesTotal(total));
        expect(shares.hasAttribute("data-structured-memory-lane-shares-over")).toBe(total > 100);
        expect(target.querySelector("[data-structured-memory-lane-carryover]")?.textContent).toBe(
            text.laneCarryoverHelp,
        );
        for (const label of [text.flowEvents, text.flowKeyLineEvents, text.requiredCap]) {
            expect(control(label).isConnected).toBe(true);
        }
    };
    assertAuto(1, 100);
    expect(target.querySelector("[data-structured-memory-lane-status]")).toBeNull();
    for (const [label, , value] of shareInputs) change(control(label) as HTMLInputElement, String(value));
    // Out of range or fractional percents leave the stored share as it was.
    const laneShares = { flow: 30, pages: 100, events: 0, evidence: 20, threads: 7 };
    for (const value of ["101", "-1", "2.5"]) {
        change(control(text.threadsShare) as HTMLInputElement, value);
        expect(read()).toMatchObject({ laneSplit: "auto", laneShares });
    }
    change(control(text.threadsShare) as HTMLInputElement, "7");
    assertAuto(2, 157);
    expect(target.querySelector('[data-structured-memory-lane-status="events"]')?.textContent).toBe(text.laneStatusOff);
    change(split, "manual");
    for (const [label] of shareInputs) expect(visible(label)).toBe(false);
    expect(target.querySelector("[data-structured-memory-lane-shares]")).toBeNull();
    expect(target.querySelector("[data-structured-memory-lane-carryover]")?.textContent).toBe(text.laneCarryoverHelp);
    for (const [label, value] of laneInputs) {
        const input = control(label) as HTMLInputElement;
        expect(split.compareDocumentPosition(input) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        change(input, String(value));
    }
    for (const [label, value] of [
        [text.flowEvents, 6],
        [text.flowKeyLineEvents, 2],
        [text.requiredCap, 731],
    ] as const)
        change(control(label) as HTMLInputElement, String(value));
    const expected = {
        laneTargets: { flow: 2401, pages: 0, events: 111, evidence: 222, threads: 333 },
        laneShares,
        flowEvents: 6,
        flowKeyLineEvents: 2,
        requiredCap: 731,
    };
    expect(read()).toMatchObject({ laneSplit: "manual", ...expected });
    change(split, "auto");
    assertAuto(2, 157);
    expect(read()).toMatchObject({ laneSplit: "auto", ...expected });
    change(split, "manual");
    expect(read()).toMatchObject({ laneSplit: "manual", ...expected });
    for (const [label, value] of laneInputs) expect((control(label) as HTMLInputElement).value).toBe(String(value));
});

it("writes the flow token target and key-line event count through their count inputs", () => {
    open();
    const read = () => settings.hypaV3Presets.items.find(({ id }) => id === "first")!.settings.structured;
    change(control(text.laneSplit) as HTMLSelectElement, "manual");
    const flow = control(text.flowTarget) as HTMLInputElement;
    const keyLines = control(text.flowKeyLineEvents) as HTMLInputElement;
    expect(flow.value).toBe("1500");
    expect(keyLines.value).toBe("3");
    for (const input of [flow, keyLines]) {
        expect(input.type).toBe("number");
        expect(input.min).toBe("0");
    }
    change(flow, "2400");
    change(keyLines, "5");
    expect(read()).toMatchObject({ laneTargets: { flow: 2400 }, flowKeyLineEvents: 5 });
    change(flow, "0");
    change(keyLines, "0");
    expect(read()).toMatchObject({ laneTargets: { flow: 0 }, flowKeyLineEvents: 0 });
});

it("writes the Timeline group size only in the selected preset", () => {
    open();
    change(selectWith("first"), "second");
    expect(settings.hypaV3Presets.selectedId).toBe("second");

    const input = control(text.eventsPerGroup) as HTMLInputElement;
    expect(input).toMatchObject({ type: "number", min: "3", max: "30", value: "10" });
    change(input, "17");
    expect(settings.hypaV3Presets.items).toMatchObject([
        { id: "first", settings: { structured: { eventsPerGroup: 10 } } },
        { id: "second", settings: { structured: { eventsPerGroup: 17 } } },
    ]);
});

it("writes page update batching only in the selected preset and keeps its event count within 1 to 10", () => {
    const first = settings.hypaV3Presets.items.find(({ id }) => id === "first")!.settings.structured;
    first.patchBatchEvents = 4;
    first.patchFlushImportant = true;
    const second = settings.hypaV3Presets.items.find(({ id }) => id === "second")!.settings.structured;
    second.patchBatchEvents = 2;
    second.patchFlushImportant = false;
    open();
    change(selectWith("first"), "second");
    const input = () => target.querySelector<HTMLInputElement>("#structured-memory-patchBatchEvents")!;
    const checkbox = () =>
        target.querySelector<HTMLInputElement>("[data-structured-memory-patch-flush-important] input[type=checkbox]")!;
    expect(input()).toMatchObject({ type: "number", min: "1", max: "10", value: "2" });
    expect(checkbox().checked).toBe(false);
    const assertPresets = (count: number, important: boolean) => {
        expect(settings.hypaV3Presets.items).toMatchObject([
            { id: "first", settings: { structured: { patchBatchEvents: 4, patchFlushImportant: true } } },
            { id: "second", settings: { structured: { patchBatchEvents: count, patchFlushImportant: important } } },
        ]);
    };
    change(input(), "7");
    assertPresets(7, false);
    checkbox().click();
    flushSync();
    assertPresets(7, true);
    checkbox().click();
    flushSync();
    assertPresets(7, false);
    for (const typed of ["0", "11"]) {
        input().value = typed;
        input().dispatchEvent(new Event("change", { bubbles: true }));
        flushSync();
        const bounded = Number(input().value);
        expect(bounded).toBeGreaterThanOrEqual(1);
        expect(bounded).toBeLessThanOrEqual(10);
        assertPresets(bounded, false);
    }
});

it("edits older-turn rebuild grouping settings only in the selected preset and hides bounds when off", () => {
    const first = settings.hypaV3Presets.items.find(({ id }) => id === "first")!.settings.structured;
    const second = settings.hypaV3Presets.items.find(({ id }) => id === "second")!.settings.structured;
    first.rebuildCompactOlder = true;
    first.rebuildRecentTurns = 30;
    second.rebuildCompactOlder = true;
    second.rebuildRecentTurns = 20;
    second.rebuildOlderMaxTurns = 4;
    second.rebuildOlderMaxTokens = 5000;
    open();
    change(selectWith("first"), "second");
    const toggle = () =>
        [...target.querySelectorAll<HTMLInputElement>("input[type=checkbox]")].find((input) =>
            input.closest("label")?.textContent?.includes(text.advancedWriter.rebuildCompactOlder),
        )!;
    const numInput = (field: string) => target.querySelector<HTMLInputElement>(`#structured-memory-${field}`);
    expect(toggle().checked).toBe(true);
    expect(numInput("rebuildRecentTurns")).toMatchObject({ type: "number", min: "0", max: "200", value: "20" });
    expect(numInput("rebuildOlderMaxTurns")).toMatchObject({ type: "number", min: "2", max: "20", value: "4" });
    expect(numInput("rebuildOlderMaxTokens")).toMatchObject({
        type: "number",
        min: "500",
        max: "64000",
        value: "5000",
    });

    change(numInput("rebuildRecentTurns")!, "45");
    change(numInput("rebuildOlderMaxTurns")!, "7");
    change(numInput("rebuildOlderMaxTokens")!, "8000");
    expect(settings.hypaV3Presets.items).toMatchObject([
        { id: "first", settings: { structured: { rebuildCompactOlder: true, rebuildRecentTurns: 30 } } },
        {
            id: "second",
            settings: {
                structured: {
                    rebuildCompactOlder: true,
                    rebuildRecentTurns: 45,
                    rebuildOlderMaxTurns: 7,
                    rebuildOlderMaxTokens: 8000,
                },
            },
        },
    ]);

    toggle().click();
    flushSync();
    expect(toggle().checked).toBe(false);
    expect(numInput("rebuildRecentTurns")).toBeNull();
    expect(numInput("rebuildOlderMaxTurns")).toBeNull();
    expect(numInput("rebuildOlderMaxTokens")).toBeNull();
    expect(second.rebuildCompactOlder).toBe(false);
});

it("writes the thread reminder turns only in the selected preset, 0 included", () => {
    open();
    change(selectWith("first"), "second");
    expect(settings.hypaV3Presets.selectedId).toBe("second");

    const input = control(text.threadReminderTurns) as HTMLInputElement;
    expect(input).toMatchObject({ type: "number", min: "0", max: "200", value: "10" });
    for (const turns of [25, 0]) {
        change(input, String(turns));
        expect(settings.hypaV3Presets.items).toMatchObject([
            { id: "first", settings: { structured: { threadReminderTurns: 10 } } },
            { id: "second", settings: { structured: { threadReminderTurns: turns } } },
        ]);
    }
});

it("stores each stage connection only on the selected preset and clears it with the first option", () => {
    const connections = [
        ["patch", "page-writer", "Page writer"],
        ["compact", "compactor", "Compactor"],
        ["chapter", "synopsis-writer", "Synopsis writer"],
        ["review", "reviewer", "Reviewer"],
    ] as const;
    settings.modelProfiles.push(
        ...connections.map(([, id, name]) => normalizeModelProfile({ id, name, modelId: "gpt4o" })),
    );
    const profileOptions = new Map(settings.modelProfiles.map(({ id, name }) => [`profile:${id}`, name]));
    open();
    change(selectWith("first"), "second");

    const read = (id: string) =>
        settings.hypaV3Presets.items.find((preset) => preset.id === id)!.settings.structured.stageProfiles;
    const defaults = { patch: "", compact: "", chapter: "", review: "" };
    const expected = { ...defaults };
    for (const [stage, id] of connections) {
        const select = stageSelect(stage);
        const [first, ...options] = select.options;
        expect(first).toMatchObject({ value: "", text: text.stageProfiles.defaultConnection });
        expect(new Map(options.map(({ value, text }) => [value, text]))).toEqual(profileOptions);

        change(select, `profile:${id}`);
        expected[stage] = id;
        expect(read("second")).toEqual(expected);
        expect(read("first")).toEqual(defaults);
    }

    const compact = stageSelect("compact");
    change(compact, compact.options[0].value);
    expect(read("second")).toEqual({ ...expected, compact: "" });
    expect(read("first")).toEqual(defaults);
});

it("keeps a deleted stage connection selected when another stage changes", () => {
    settings.modelProfiles.push(normalizeModelProfile({ id: "compactor", name: "Compactor", modelId: "gpt4o" }));
    const structured = () => settings.hypaV3Presets.items.find(({ id }) => id === "first")!.settings.structured;
    structured().stageProfiles.patch = "retired-writer";
    open();

    const expectDeletedSelection = () => {
        const patch = stageSelect("patch");
        expect(patch.value).toBe("profile:retired-writer");
        expect(patch.options[patch.selectedIndex]?.text).toBe(text.stageProfiles.deletedConnection("retired-writer"));
        expect(target.querySelector('[data-structured-memory-stage-deleted="patch"]')?.textContent).toBe(
            text.stageProfiles.deletedWarning,
        );
        expect(target.querySelector('[data-structured-memory-stage-deleted="compact"]')).toBeNull();
    };
    expectDeletedSelection();
    change(stageSelect("compact"), "profile:compactor");
    expect(structured().stageProfiles).toEqual({
        patch: "retired-writer",
        compact: "compactor",
        chapter: "",
        review: "",
    });
    expectDeletedSelection();
    change(stageSelect("patch"), "");
    expect(target.querySelector('[data-structured-memory-stage-deleted="patch"]')).toBeNull();
});

it("shows each lane's target against the maximum a send applies, following the shares, the split and a reduced budget", () => {
    open();
    const fmt = (value: number) => value.toLocaleString();
    const amount = (lane: string) =>
        target.querySelector(`[data-structured-memory-lane="${lane}"] [data-structured-memory-lane-amount]`)!
            .textContent;
    const width = (lane: string) =>
        parseFloat(target.querySelector<HTMLElement>(`[data-structured-memory-lane-part="${lane}"]`)!.style.width);
    const maximum = () => target.querySelector("[data-structured-memory-lane-maximum]")!.textContent;
    // The preset's 6000 tokens fit half of the prompt budget (20000 - 1000), so they apply whole.
    expect(maximum()).toBe(text.laneMaximum(fmt(6000)));
    expect(["flow", "pages", "events", "evidence", "threads"].map(amount)).toEqual(
        [1500, 2700, 900, 600, 300].map((tokens) => text.laneTokens(fmt(tokens))),
    );
    expect(["flow", "pages", "events", "evidence", "threads"].map(width)).toEqual([25, 45, 15, 10, 5]);
    // Over 100% the bar holds the sum, so every part stays in proportion.
    change(control(text.flowShare) as HTMLInputElement, "50");
    expect(amount("flow")).toBe(text.laneTokens(fmt(3000)));
    expect(width("flow")).toBeCloseTo(40);
    expect(width("pages")).toBeCloseTo(36);
    // A budget over half of the prompt budget is reduced, and the lanes divide what is applied.
    change(control(hypa.memoryBudgetTokensLabel) as HTMLInputElement, "50000");
    expect(maximum()).toBe(text.laneMaximum(fmt(9500)));
    expect(amount("flow")).toBe(text.laneTokens(fmt(4750)));
    change(control(text.laneSplit) as HTMLSelectElement, "manual");
    expect(amount("flow")).toBe(text.laneOfMaximum(16));
    change(control(text.flowTarget) as HTMLInputElement, "4750");
    expect(amount("flow")).toBe(text.laneOfMaximum(50));
    // Counts under the maximum are drawn against it, leaving the rest of the bar empty.
    expect(width("flow")).toBeCloseTo(50);
});

it("sets, turns off and restores the preset's compaction limits, and says when nothing compacts by itself", () => {
    const copy = language.dynamicCompaction;
    const stored = () => settings.hypaV3Presets.items[0].settings.structured.dynamicCompaction;
    const row = (name: string) => target.querySelector<HTMLElement>(`[data-dynamic-compaction="${name}"]`)!;
    const select = (name: string) => row(name).querySelector("select")!;
    const box = (name: string) => row(name).querySelector<HTMLInputElement>("input[type=number]");
    // A preset saved before these settings existed.
    delete (settings.hypaV3Presets.items[0].settings.structured as Partial<StructuredMemorySettings>).dynamicCompaction;
    open();
    expect(target.textContent).toContain(copy.presetHelp);
    expect(["patchCount", "itemChanges", "stalePercent", "patchTokens"].map((name) => box(name)!.value)).toEqual([
        "20",
        "5",
        "20",
        "10000",
    ]);
    expect([...select("patchCount").options].map((option) => option.value)).toEqual(["limit", "off"]);

    change(box("patchCount")!, "12");
    expect(stored()).toEqual({ ...DEFAULT_DYNAMIC_COMPACTION_POLICY, patchCount: 12 });
    for (const [name, value] of [
        ["patchCount", ""],
        ["patchCount", "0"],
        ["patchCount", "1.5"],
        ["stalePercent", "101"],
    ]) {
        change(box(name)!, value);
        expect(stored(), `${name} = "${value}"`).toEqual({ ...DEFAULT_DYNAMIC_COMPACTION_POLICY, patchCount: 12 });
    }

    for (const name of ["patchCount", "itemChanges", "stalePercent", "patchTokens"]) change(select(name), "off");
    expect(box("patchCount")).toBeNull();
    expect(target.querySelector("[data-dynamic-compaction-off]")).toBeNull();
    row("onCacheExpiry").querySelector<HTMLInputElement>("input[type=checkbox]")!.click();
    flushSync();
    expect(stored()).toEqual({
        patchCount: null,
        itemChanges: null,
        stalePercent: null,
        patchTokens: null,
        onCacheExpiry: false,
    });
    expect(target.querySelector("[data-dynamic-compaction-off]")!.textContent).toBe(copy.allOff);

    change(select("itemChanges"), "limit");
    expect(stored()).toMatchObject({ patchCount: null, itemChanges: 5 });
    expect(target.querySelector("[data-dynamic-compaction-off]")).toBeNull();

    // The other preset keeps its own policy.
    change(selectWith("second"), "second");
    expect(box("patchCount")!.value).toBe("20");
    expect(settings.hypaV3Presets.items[1].settings.structured.dynamicCompaction).toEqual(
        DEFAULT_DYNAMIC_COMPACTION_POLICY,
    );
});

it("draws the recent timeline from the window, the flow target and both event counts, and marks an empty part off", () => {
    open();
    const part = (name: string) =>
        [...target.querySelector(`[data-structured-memory-timeline-part="${name}"]`)!.children].map((line) =>
            line.textContent!.trim(),
        );
    const strip = text.timeline;
    const tokens = (value: number) => text.laneTokens(value.toLocaleString());
    expect(part("window")).toEqual([strip.window, strip.windowValue(3)]);
    expect(part("full")).toEqual([strip.full, strip.fullValue(tokens(1500)), strip.keyLines(3)]);
    expect(part("titles")).toEqual([strip.titles, strip.titlesValue(8)]);
    change(control(text.windowTurns) as HTMLInputElement, "5");
    change(control(text.flowKeyLineEvents) as HTMLInputElement, "0");
    change(control(text.flowEvents) as HTMLInputElement, "0");
    change(control(text.flowShare) as HTMLInputElement, "40");
    expect(part("window")).toEqual([strip.window, strip.windowValue(5)]);
    expect(part("full")).toEqual([strip.full, strip.fullValue(tokens(2400))]);
    expect(part("titles")).toEqual([strip.titles, strip.off]);
    // A share of 0 leaves the title-only lane, whatever the key-line count says.
    change(control(text.flowKeyLineEvents) as HTMLInputElement, "4");
    change(control(text.flowShare) as HTMLInputElement, "0");
    expect(part("full")).toEqual([strip.full, strip.fullOff]);
    expect(target.querySelector('[data-structured-memory-lane-status="flow"]')?.textContent).toBe(
        text.laneStatusTitlesOnly,
    );
    change(control(text.laneSplit) as HTMLSelectElement, "manual");
    expect(part("full")).toEqual([strip.full, strip.fullValue(tokens(1500)), strip.keyLines(4)]);
    expect(target.querySelector('[data-structured-memory-lane-status="flow"]')).toBeNull();
});

it("edits HypaV3 preset and Structured Memory controls directly without a global algorithm selector", () => {
    open();
    const preset = () => settings.hypaV3Presets.items.find(({ id }) => id === "first")!.settings;
    expect(selectWith("first").value).toBe("first");
    change(control(hypa.memoryBudgetTokensLabel) as HTMLInputElement, "2345");
    expect(preset().memoryBudgetTokens).toBe(2345);
    change(control(hypa.maxChatsPerSummaryLabel) as HTMLInputElement, "8");
    expect(preset().maxChatsPerSummary).toBe(8);
    change(control(text.windowTurns) as HTMLInputElement, "7");
    expect(preset().structured.windowTurns).toBe(7);
});

it("shows and edits the open chat's stored preset while preserving the Settings preset", () => {
    const ref = { chaId: "c", chatId: "k" };
    setChatMeta(ref, { memoryPresetId: "second" });
    selectCharacter("c");
    selectChat("c", "k");
    open();
    expect(selectWith("first").value).toBe("second");
    expect(target.querySelector("[data-chat-memory-preset-note]")?.textContent).toBe(
        language.chatMemory.editingChatPreset,
    );
    expect((control(hypa.memoryBudgetTokensLabel) as HTMLInputElement).value).toBe("4321");
    change(control(hypa.memoryBudgetTokensLabel) as HTMLInputElement, "2345");
    change(control(text.windowTurns) as HTMLInputElement, "7");
    expect(settings.hypaV3Presets.items.find(({ id }) => id === "second")!.settings).toMatchObject({
        memoryBudgetTokens: 2345,
        structured: { windowTurns: 7 },
    });
    expect(settings.hypaV3Presets.items.find(({ id }) => id === "first")!.settings).toMatchObject({
        memoryBudgetTokens: 6000,
        structured: { windowTurns: 3 },
    });
    expect(settings.hypaV3Presets.selectedId).toBe("first");
    expect(chatEntry(ref)).toHaveProperty("memoryPresetId", "second");
});

it.each(["existing", "absent", "deleted", "home"] as const)(
    "routes preset selection, Create and Import for an %s chat preset to the proper owner",
    async (state) => {
        const ref = { chaId: "c", chatId: "k" };
        const other = { chaId: "c", chatId: "other" };
        if (state === "existing" || state === "deleted")
            setChatMeta(ref, { memoryPresetId: state === "existing" ? "second" : "gone" });
        if (state !== "home") {
            selectCharacter("c");
            selectChat("c", "k");
        }
        open();
        const owns = state === "existing";
        expect(selectWith("first").value).toBe(owns ? "second" : "first");
        expect(!!target.querySelector("[data-chat-memory-preset-note]")).toBe(owns);
        const assertSelection = (id: string) => {
            expect(settings.hypaV3Presets.selectedId).toBe(owns ? "first" : id);
            if (owns) expect(chatEntry(ref)).toHaveProperty("memoryPresetId", id);
            else if (state === "deleted") expect(chatEntry(ref)).toHaveProperty("memoryPresetId", "gone");
            else expect(chatEntry(ref)).not.toHaveProperty("memoryPresetId");
        };
        change(selectWith("first"), owns ? "first" : "second");
        assertSelection(owns ? "first" : "second");
        const button = (icon: string) => {
            const result = [...target.querySelectorAll("button")].find((entry) => entry.querySelector(`.${icon}`));
            expect(result).toBeDefined();
            return result!;
        };
        button("lucide-plus").click();
        flushSync();
        const created = settings.hypaV3Presets.items.at(-1)!;
        expect(created.name).toBe("New Preset");
        expect(created.id).not.toBe("first");
        expect(created.id).not.toBe("second");
        assertSelection(created.id);
        let answer!: (file: { name: string; data: Uint8Array }) => void;
        picker.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    answer = resolve;
                }),
        );
        button("lucide-hard-drive-upload").click();
        expect(picker).toHaveBeenCalledOnce();
        // Selection can move while the chooser is open; Import keeps the target that opened it.
        setChatMeta(other, { memoryPresetId: "second" });
        selectCharacter("c");
        selectChat("c", "other");
        flushSync();
        answer({
            name: "memory.json",
            data: new TextEncoder().encode(
                JSON.stringify({
                    type: "risu",
                    ver: 1,
                    data: { name: "Imported memory", settings: { memoryBudgetTokens: 1234 } },
                }),
            ),
        });
        for (let i = 0; i < 10; i++) {
            await Promise.resolve();
            flushSync();
        }
        const imported = settings.hypaV3Presets.items.at(-1)!;
        expect(imported.name).toBe("Imported memory");
        expect(imported.id).not.toBe(created.id);
        assertSelection(imported.id);
        expect(chatEntry(other)).toHaveProperty("memoryPresetId", "second");
    },
);

function commitNumber(input: HTMLInputElement, value = input.value) {
    input.value = value;
    input.dispatchEvent(new Event("change", { bubbles: true }));
    flushSync();
}

it.each([
    ["rebuildOlderMaxTokens", "8000", 6000],
    ["rebuildOlderMaxTurns", "12", 5],
    ["relationshipStandingSoftChars", "300", 220],
    ["heldAutoPromote", "10", 0],
] as const)("keeps unfinished digits in %s until they form a valid number", (field, digits, initial) => {
    settings.hypaV3Presets.items[0].settings.structured[field] = initial;
    open();
    const input = target.querySelector<HTMLInputElement>(`#structured-memory-${field}`)!;
    const stored = () => settings.hypaV3Presets.items[0].settings.structured[field];

    change(input, "");
    for (let i = 0; i < digits.length; i++) {
        change(input, input.value + digits[i]);
        expect(input.value).toBe(digits.slice(0, i + 1));
        if (i === 0) expect(stored()).toBe(initial);
    }
    commitNumber(input);
    expect(input.value).toBe(digits);
    expect(stored()).toBe(Number(digits));
});

it("saves a pasted token limit immediately and normalizes unfinished entries only on commit", () => {
    open();
    const input = target.querySelector<HTMLInputElement>("#structured-memory-rebuildOlderMaxTokens")!;
    const stored = () => settings.hypaV3Presets.items[0].settings.structured.rebuildOlderMaxTokens;
    change(input, "8400");
    expect(stored()).toBe(8400);
    for (const [typed, expected] of [
        ["8", 500],
        ["65000", 64000],
        ["7412.5", 7412],
        ["", 7412],
    ] as const) {
        const previous = stored();
        change(input, typed);
        expect(input.value).toBe(typed);
        expect(stored()).toBe(previous);
        commitNumber(input);
        expect(input.value).toBe(String(expected));
        expect(stored()).toBe(expected);
    }
});

it("drops an unfinished token limit when switching presets with the same saved limit", () => {
    open();
    const input = () => target.querySelector<HTMLInputElement>("#structured-memory-rebuildOlderMaxTokens")!;
    const first = input();
    first.focus();
    change(first, "8");
    settings.hypaV3Presets.selectedId = "second";
    // Chrome sends a final change while the focused input is being removed.
    commitNumber(first);
    expect(input().value).toBe("6000");
    commitNumber(input());
    expect(settings.hypaV3Presets.items.map((preset) => preset.settings.structured.rebuildOlderMaxTokens)).toEqual([
        6000, 6000,
    ]);
});

it("edits advanced writer settings with temperature warning and normalization", () => {
    open();
    const box = target.querySelector("[data-structured-memory-advanced-writer]")!;
    expect(box).not.toBeNull();
    const warning = () => box.querySelector("[data-structured-memory-temperature-warning]")!;
    expect(warning().getAttribute("data-structured-memory-temperature-warning")).toBe("idle");
    expect(warning().textContent).toContain(text.advancedWriter.writerTemperatureWarning);

    const read = () => settings.hypaV3Presets.items.find(({ id }) => id === "first")!.settings.structured;
    const input = (field: string) => target.querySelector<HTMLInputElement>(`#structured-memory-${field}`)!;

    change(input("writerTemperature"), "0.35");
    expect(warning().getAttribute("data-structured-memory-temperature-warning")).toBe("active");
    expect(warning().textContent).toContain(text.advancedWriter.warning);
    change(input("createConfidence"), "0.65");
    change(input("pageCandidates"), "12");
    commitNumber(input("heldAutoPromote"), "1");
    expect(read()).toMatchObject({
        writerTemperature: 0.35,
        createConfidence: 0.65,
        pageCandidates: 12,
        heldAutoPromote: 2,
    });
    expect(input("heldAutoPromote").value).toBe("2");

    commitNumber(input("writerTemperature"), "5");
    expect(read().writerTemperature).toBe(2);
    expect(input("writerTemperature").value).toBe("2");
    commitNumber(input("createConfidence"), "");
    expect(read().createConfidence).toBe(0.65);
    expect(input("createConfidence").value).toBe("0.65");
});

it("edits relationship Soft/Hard limits with dynamic auto-cap placeholder and nullable clearing", () => {
    open();
    const read = () => settings.hypaV3Presets.items.find(({ id }) => id === "first")!.settings.structured;
    const softInput = () => target.querySelector<HTMLInputElement>("#structured-memory-relationshipStandingSoftChars")!;
    const hardInput = () => target.querySelector<HTMLInputElement>("#structured-memory-relationshipStandingHardChars")!;

    expect(softInput().value).toBe("150");
    expect(hardInput().value).toBe("");
    expect(hardInput().placeholder).toBe("210");
    expect(read().relationshipStandingHardChars).toBeNull();

    // Changing Soft updates automatic Hard cap placeholder immediately while Hard is null.
    change(softInput(), "300");
    expect(read().relationshipStandingSoftChars).toBe(300);
    expect(hardInput().placeholder).toBe("410");

    // Explicit Hard below Soft is clamped to Soft on commit; clearing restores null + placeholder.
    commitNumber(hardInput(), "250");
    expect(read().relationshipStandingHardChars).toBe(300);
    expect(hardInput().value).toBe("300");

    change(hardInput(), "450");
    expect(read().relationshipStandingHardChars).toBe(450);

    change(hardInput(), "");
    expect(read().relationshipStandingHardChars).toBeNull();
    expect(hardInput().value).toBe("");
    expect(hardInput().placeholder).toBe("410");

    // Technical ceiling clamp at 4000.
    commitNumber(hardInput(), "5000");
    expect(read().relationshipStandingHardChars).toBe(4000);
    expect(hardInput().value).toBe("4000");
});

it("shows a muted fallback notice below stage connections that differ from the active memory fallback", () => {
    open();
    settings.modelProfiles = [
        ...settings.modelProfiles,
        normalizeModelProfile({ id: "stage-p", name: "Cheap Patch", modelId: "gpt-4o-mini" }),
        normalizeModelProfile({ id: "fb-mem", name: "Strong Fallback", modelId: "gpt-5.5" }),
    ];
    setSubFallbackSlot(activeModelPreset.id, "fb-mem");
    flushSync();

    const patchSelect = target.querySelector<HTMLSelectElement>("#structured-memory-stage-patch")!;
    expect(target.querySelector('[data-structured-memory-stage-fallback-notice="patch"]')).toBeNull();

    changeSelect(patchSelect, "profile:stage-p");
    flushSync();
    expect(target.querySelector('[data-structured-memory-stage-fallback-notice="patch"]')?.textContent?.trim()).toBe(
        language.modelProfiles.overrideFallbackNotice("Strong Fallback"),
    );

    changeSelect(patchSelect, "profile:fb-mem");
    flushSync();
    expect(target.querySelector('[data-structured-memory-stage-fallback-notice="patch"]')).toBeNull();
});
