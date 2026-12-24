// @vitest-environment happy-dom

import { flushSync } from "svelte";
import { get } from "svelte/store";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { dynamicSlotFigures, type ContextDynamicSection, type ContextReport } from "../../../shared/contextReport.ts";
import { dynamicSectionRows } from "../Others/dynamicSectionRows";
import {
    backLoreSection,
    compactedSection,
    composedSection,
    offLoreSection,
    olderSection,
    patchedSection,
} from "../Others/tests/dynamicSectionFixtures";
import type { MemoryTaskStatus } from "../../../shared/jobs.ts";

const mocks = vi.hoisted(() => ({
    authFetch: vi.fn<typeof import("src/ts/storage/serverAuth").authFetch>(),
}));

vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());
vi.mock("src/ts/storage/serverAuth", async () =>
    (await import("src/ts/storage/tests/serverAuthMock")).createServerAuthMock({ authFetch: mocks.authFetch }),
);

import { language } from "src/lang";
import { alertError } from "src/ts/alert";
import { noteMemoryHealth } from "src/ts/process/chatStatus.svelte";
import { noteMemoryTaskFrame } from "src/ts/process/memoryTasks.svelte";
import { MEMORY_TASKS_PATH } from "../../../shared/events.ts";
import {
    appendMessage,
    findChat,
    patchMessage,
    removeMessages,
    selectChat,
    setChatMeta,
    type ChatRef,
} from "src/ts/storage/chatStore.svelte";
import { selectCharacter } from "src/ts/storage/selection.svelte";
import { settings } from "src/ts/storage/settingsViews.svelte";
import { hypaV3ModalOpen, MEMORY_SETTINGS_MENU, SettingsMenuIndex, settingsOpen } from "src/ts/stores.svelte";
import {
    chip,
    chipText,
    install,
    keydown,
    memoryWord,
    openPanel,
    panel,
    ref,
    render,
    reply,
    report,
    settle,
    setupContextMeter,
    target,
    trimmed,
    unmountMeters,
    type ChatMemory,
} from "./tests/contextMeterHarness";

setupContextMeter();

/** Sets the chat's memory mode and switch, as the sidebar's memory panel does. */
function setMemory(memory: ChatMemory) {
    setChatMeta(ref, memory);
    flushSync();
}
const memoryBlock = () => panel()?.querySelector<HTMLElement>("[data-context-meter-memory-now]") ?? null;
const memoryNotes = () =>
    [...(memoryBlock()?.querySelectorAll<HTMLElement>("[data-context-meter-memory-note]") ?? [])].map((note) => [
        note.dataset.contextMeterMemoryNote,
        note.textContent?.trim(),
        note.classList.contains("text-danger-500"),
    ]);

/** A live-update `memoryTask` frame for `chat` (the meter's chat by default); a terminal holds no revision fence. */
function taskFrame(status: MemoryTaskStatus, chat: ChatRef = ref) {
    noteMemoryTaskFrame({ type: "memoryTask", epoch: "e", characterId: chat.chaId, chatId: chat.chatId, status });
    flushSync();
}
const live = (state: "queued" | "running", done = 0, total = 0): MemoryTaskStatus => ({
    taskId: "t1",
    state,
    done,
    total,
});
const ended = (
    state: "done" | "failed" | "cancelled" | "skipped",
    extra: Partial<Extract<MemoryTaskStatus, { terminalRevision: string | null }>> = {},
): MemoryTaskStatus => ({ taskId: "t1", state, done: 8, total: 8, terminalRevision: null, ...extra });
const taskBlock = () => panel()?.querySelector<HTMLElement>("[data-context-meter-task]") ?? null;

describe("Structured Memory in the context meter", () => {
    it("shows memory tokens and gives uncovered history priority over writer state, falling back to memory-on without a writer", () => {
        install([reply("m1", { context: report() })], { memoryMode: "structuredMemory", memoryEnabled: true });
        render();
        for (const coverage of ["gap", "unknown", "covered"] as const) {
            for (const state of ["recorded", "pending", "failed", "paused", "notAutomatic", undefined] as const) {
                patchMessage(ref, "m1", {
                    generationInfo: {
                        context: report({
                            memory: {
                                kind: "structuredMemory",
                                tokens: 137,
                                coverage,
                                ...(state ? { writer: { state } } : {}),
                            },
                        }),
                    },
                });
                flushSync();
                const word =
                    coverage === "gap"
                        ? language.contextUsage.gap
                        : coverage === "unknown"
                          ? language.structuredMemory.meter.status.unknown
                          : state
                            ? language.structuredMemory.meter.status[state]
                            : language.contextUsage.memoryOn;
                expect(chipText(), `${coverage}/${state}`).toBe(
                    `3 turns · ${language.contextUsage.tokens("137")} · ${word} · 75%`,
                );
                // Only uncovered history warns: the health badge owns the writer's states.
                expect(memoryWord()!.dataset.tone, `${coverage}/${state}`).toBe(coverage === "gap" ? "warn" : "plain");
            }
        }
    });

    it("reads titles once per structured popover opening and lists included, unverified and left-out items with lane spend and budget", async () => {
        const memory: NonNullable<ContextReport["memory"]> = {
            kind: "structuredMemory",
            coverage: "covered",
            tokens: 137,
            budget: 500,
            items: [
                { id: "same", kind: "event", lane: "flow", tokens: 100, reason: "recent", verified: true },
                { id: "same", kind: "thread", lane: "threads", tokens: 37, reason: "open", verified: false },
            ],
            excluded: [{ id: "omitted", kind: "event", lane: "events", reason: "budget" }],
            excludedTotal: 1,
            lanes: [
                { lane: "flow", spent: 100, target: Number.MAX_SAFE_INTEGER },
                { lane: "threads", spent: 37, target: 80 },
            ],
        };
        mocks.authFetch
            .mockReset()
            .mockResolvedValueOnce(
                Response.json({
                    revision: "r1",
                    pages: [],
                    events: [
                        { id: "same", title: "A promise" },
                        { id: "omitted", title: "Left behind" },
                    ],
                    threads: [{ id: "same", title: "Find the key" }],
                    runs: [],
                }),
            )
            .mockResolvedValueOnce(new Response("unavailable", { status: 503 }));
        install([reply("m1", { context: report({ memory }) })]);
        render();
        await settle();
        expect(mocks.authFetch).not.toHaveBeenCalled();
        const opened = await openPanel();
        expect(mocks.authFetch.mock.calls.map(([url]) => url)).toEqual(["/api/memory/structured/c/k?writer=omit"]);
        const rows = () => [...panel()!.querySelectorAll<HTMLElement>("[data-memory-manifest-item]")];
        expect(
            rows().map((row) => [
                row.dataset.memoryManifestItem,
                row.querySelector("[title]")?.getAttribute("title"),
                row.querySelector("[data-memory-manifest-verified]")?.getAttribute("data-memory-manifest-verified"),
            ]),
        ).toEqual([
            ["flow", "A promise", "true"],
            ["threads", "Find the key", "false"],
        ]);
        expect(opened.querySelector('[data-memory-manifest-excluded="budget"]')?.textContent).toContain("Left behind");
        expect(opened.querySelector('[data-memory-manifest-lane="flow"]')?.textContent).toContain("100");
        expect(opened.querySelector('[data-memory-manifest-lane="threads"]')?.textContent).toContain("37 / 80");
        expect(opened.querySelector("[data-context-meter-memory]")?.textContent).toContain("137 / 500");
        patchMessage(ref, "m1", { generationInfo: { context: report({ memory: { ...memory, tokens: 138 } }) } });
        await settle();
        expect(mocks.authFetch).toHaveBeenCalledTimes(1);
        keydown(opened, "Escape");
        patchMessage(ref, "m1", { generationInfo: { context: report({ memory }) } });
        await settle();
        expect(mocks.authFetch).toHaveBeenCalledTimes(1);
        await openPanel();
        expect(mocks.authFetch).toHaveBeenCalledTimes(2);
        expect(rows()).toHaveLength(2);
        expect(rows().every((row) => row.querySelector("span")?.textContent === "")).toBe(true);
        expect(panel()!.textContent).not.toContain("A promise");
        keydown(panel()!, "Escape");
        patchMessage(ref, "m1", {
            generationInfo: { context: report({ memory: { kind: "hypaV3", tokens: 137, coverage: "covered" } }) },
        });
        await openPanel();
        expect(mocks.authFetch).toHaveBeenCalledTimes(2);
        expect(panel()!.querySelector("[data-memory-manifest]")).toBeNull();
    });

    it("shows the on-hold exclusion label and what a required page left out in the memory manifest", async () => {
        const memory: NonNullable<ContextReport["memory"]> = {
            kind: "structuredMemory",
            coverage: "covered",
            tokens: 137,
            excluded: [
                { id: "promise", kind: "thread", lane: "threads", reason: "on-hold" },
                { id: "ada", kind: "page", lane: "required", reason: "budget" },
            ],
            excludedTotal: 2,
        };
        mocks.authFetch.mockReset().mockResolvedValueOnce(
            Response.json({
                revision: "r1",
                pages: [{ id: "ada", title: "Ada" }],
                events: [],
                threads: [{ id: "promise", title: "Keep the promise" }],
                runs: [],
            }),
        );
        install([reply("m1", { context: report({ memory }) })]);
        render();
        const opened = await openPanel();
        const cells = (reason: string) =>
            [...opened.querySelector(`[data-memory-manifest-excluded="${reason}"]`)!.children].map((cell) =>
                cell.textContent?.trim(),
            );
        const text = language.structuredMemory.manifest;
        expect(cells("on-hold")).toContain(text.exclusions["on-hold"]);
        expect(cells("budget")).toEqual(["Ada", text.lanes.required, text.olderSections]);
    });
});

describe("the chat's memory as it is now", () => {
    const hypa = (on: boolean): ChatMemory => ({ memoryMode: "hypaV3", memoryEnabled: on });
    const covered = () => trimmed({ memory: { kind: "hypaV3", tokens: 300, coverage: "covered" } });
    const s = language.contextUsage;

    it("names no memory while none is set up, whatever the last reply was sent with", () => {
        install([reply("m1", { context: covered() })], null);
        render();
        expect(chipText()).toBe("2 turns · 75%");
        expect(memoryWord()).toBeNull();
        expect(chip()!.getAttribute("aria-label")).toBe(s.chipLabel(s.trimmedSummary("2 turns")));
    });

    it("follows the chat's switch at once: off drops the last reply's coverage, on brings it back", () => {
        install([reply("m1", { context: covered() })]);
        render();
        expect(chipText()).toBe(`2 turns · ${s.summarized} · 75%`);
        setMemory(hypa(false));
        expect(chipText()).toBe(`2 turns · ${s.memoryOff} · 75%`);
        expect(chip()!.getAttribute("aria-label")).toBe(
            s.chipLabel(`${s.trimmedSummary("2 turns")}; ${s.memoryNowOffSummary("HypaV3")}`),
        );
        setMemory(hypa(true));
        expect(chipText()).toBe(`2 turns · ${s.summarized} · 75%`);
    });

    it("says memory on, without the last reply's coverage, when that reply used no memory or another one", () => {
        install([reply("m1", { context: report() })], hypa(true));
        render();
        expect(chipText()).toBe(`3 turns · ${s.memoryOn} · 75%`);
        expect(memoryWord()!.dataset.tone).toBe("plain");
        expect(chip()!.getAttribute("aria-label")).toBe(
            s.chipLabel(`${s.fullSummary(75)}; ${s.memoryNowOnSummary("HypaV3")}`),
        );
        // A Structured Memory reply's tokens and writer word are not HypaV3's.
        patchMessage(ref, "m1", {
            generationInfo: {
                context: report({
                    memory: { kind: "structuredMemory", tokens: 137, coverage: "gap", writer: { state: "failed" } },
                }),
            },
        });
        flushSync();
        expect(chipText()).toBe(`3 turns · ${s.memoryOn} · 75%`);
        expect(memoryWord()!.dataset.tone).toBe("plain");
    });

    it("reports no memory when the chat leaves memoryMode unset", () => {
        install([reply("m1", { inputTokens: 600, maxContext: 1000 })]);
        render();
        expect(chipText()).toBe("60%");
        expect(chip()!.getAttribute("aria-label")).toBe(s.chipLabel(s.legacySummary(60)));
        setChatMeta(ref, { memoryEnabled: true });
        flushSync();
        expect(chipText()).toBe("60%");
    });

    it("shows the line before the first reply once memory is set up, with a popover of the memory alone", async () => {
        install([{ chatId: "u1", role: "user", data: "hello" }], hypa(true));
        render();
        expect(chipText()).toBe(s.memoryOn);
        expect(chip()!.getAttribute("aria-label")).toBe(s.chipLabelNoReply(s.memoryNowOnSummary("HypaV3")));
        const opened = await openPanel();
        expect(opened.textContent).toContain(s.noReplyYet);
        expect(opened.textContent).not.toContain(s.asOfLastReply);
        expect(memoryBlock()!.dataset.contextMeterMemoryNow).toBe("on");
        expect(memoryNotes()).toEqual([]);
        expect(opened.querySelector("[data-context-meter-headline], [data-context-meter-history]")).toBeNull();
        // Unsetting the mode leaves no memory and no report: the line and its popover go.
        setChatMeta(ref, {}, ["memoryMode"]);
        flushSync();
        expect(chip()).toBeNull();
        expect(panel()).toBeNull();
    });

    it("warns of memory off only while history is left out and the chat did not silence the trim question", () => {
        install([reply("m1", { context: report() })], hypa(false));
        render();
        expect(memoryWord()!.textContent).toBe(s.memoryOff);
        expect(memoryWord()!.dataset.tone).toBe("plain");
        patchMessage(ref, "m1", { generationInfo: { context: trimmed() } });
        flushSync();
        expect(memoryWord()!.dataset.tone).toBe("warn");
        expect(memoryWord()!.classList.contains("text-danger-500")).toBe(true);
        // "Don't ask again" holds while it equals the owner's count (0 for a character that never counted).
        setChatMeta(ref, { memoryTrimAck: 0 });
        flushSync();
        expect(memoryWord()!.dataset.tone).toBe("plain");
        setChatMeta(ref, { memoryTrimAck: 1 });
        flushSync();
        expect(memoryWord()!.dataset.tone).toBe("warn");
    });

    it("states the memory in the popover and says how the last reply differed", async () => {
        install([reply("m1", { context: covered() })]);
        render();
        await openPanel();
        const state = () => memoryBlock()!.querySelector(".text-right")!.textContent?.trim();
        expect(memoryBlock()!.dataset.contextMeterMemoryNow).toBe("on");
        expect(state()).toBe(s.memoryNowOn("HypaV3"));
        expect(memoryNotes()).toEqual([]);

        // Off after a reply that used it: the history it left out goes unsummarized from now on.
        setMemory(hypa(false));
        expect(memoryBlock()!.dataset.contextMeterMemoryNow).toBe("off");
        expect(state()).toBe(s.memoryNowOff("HypaV3"));
        expect(memoryNotes()).toEqual([
            ["leftOut", s.memoryOffLeftOut(2), true],
            ["last", s.memoryLastUsed("HypaV3"), false],
        ]);
        setChatMeta(ref, { memoryTrimAck: 0 });
        flushSync();
        expect(memoryNotes()[0]).toEqual(["leftOut", s.memoryOffLeftOut(2), false]);

        // On after a reply sent without it.
        patchMessage(ref, "m1", { generationInfo: { context: trimmed() } });
        setMemory(hypa(true));
        expect(memoryNotes()).toEqual([["last", s.memoryLastWithout, false]]);

        // No memory set up: only the way to the settings.
        setChatMeta(ref, {}, ["memoryMode", "memoryEnabled"]);
        flushSync();
        expect(memoryBlock()!.dataset.contextMeterMemoryNow).toBe("none");
        expect(state()).toBe(s.memoryNowNone);
        expect(memoryNotes()).toEqual([["leftOut", s.memoryNoneLeftOut(2), false]]);
        expect(memoryBlock()!.querySelector("[data-context-meter-memory-toggle]")).toBeNull();
        expect(memoryBlock()!.querySelector("[data-context-meter-memory-panel]")).toBeNull();
        memoryBlock()!.querySelector<HTMLButtonElement>("[data-context-meter-memory-now-settings]")!.click();
        flushSync();
        expect(get(SettingsMenuIndex)).toBe(MEMORY_SETTINGS_MENU);
        expect(panel()).toBeNull();
    });

    it("switches the chat's memory from the popover, dropping the trim acknowledgement as it turns on", async () => {
        install([reply("m1", { context: trimmed() })], hypa(false));
        setChatMeta(ref, { memoryTrimAck: 0 });
        render();
        await openPanel();
        const toggle = () => memoryBlock()!.querySelector<HTMLButtonElement>("[data-context-meter-memory-toggle]")!;
        expect(toggle().textContent).toBe(s.memoryTurnOn);
        toggle().click();
        flushSync();
        expect(findChat(ref)).toMatchObject({ memoryEnabled: true });
        expect(findChat(ref)).not.toHaveProperty("memoryTrimAck");
        expect(chipText()).toBe(`2 turns · ${s.memoryOn} · 75%`);
        // The popover stays for the next press.
        expect(toggle().textContent).toBe(s.memoryTurnOff);
        toggle().click();
        flushSync();
        expect(findChat(ref)).toMatchObject({ memoryEnabled: false });
        expect(memoryWord()!.textContent).toBe(s.memoryOff);
    });

    it("opens the chat's memory panel for HypaV3 and Structured Memory only", async () => {
        install([reply("m1", { inputTokens: 600, maxContext: 1000 })]);
        render();
        await openPanel();
        const button = () => memoryBlock()!.querySelector<HTMLButtonElement>("[data-context-meter-memory-panel]");
        expect(button()).toBeNull();
        setMemory({ memoryMode: "structuredMemory", memoryEnabled: false });
        expect(button()!.textContent).toBe(language.structuredMemory.panel.title);
        setMemory(hypa(true));
        expect(button()!.textContent).toBe(language.hypaMemoryV3Modal);
        button()!.click();
        flushSync();
        expect(get(hypaV3ModalOpen)).toBe(true);
        expect(panel()).toBeNull();
    });
});

describe("the popover", () => {
    it("ends the composition with unused HypaV3 reserve and scales its warning tick to fit it", async () => {
        const s = language.contextUsage;
        const sections: ContextReport["sections"] = [
            { kind: "history", tokens: 400 },
            { kind: "main", tokens: 300 },
            { kind: "memory", tokens: 100 },
        ];
        const memory = { kind: "hypaV3", tokens: 100, reserved: 500, summarizeIn: 100, coverage: "covered" } as const;
        install([reply("m1", { context: report({ sections, input: 800, adjustment: 0, memory }) })]);
        render();
        const opened = await openPanel();
        const bar = opened.querySelector("[data-context-meter-bar]")!;
        const track = bar.querySelector<HTMLElement>(".h-3")!;
        const reserve = bar.querySelector<HTMLElement>("[data-context-meter-reserve]")!;
        // Scale = max(800, 700 + max(500, 100)) = 1,200; unused reserve = 400.
        expect(
            [...track.children].slice(0, 3).map((segment) => parseFloat((segment as HTMLElement).style.width)),
        ).toEqual([25, (100 / 1200) * 100, (400 / 1200) * 100]);
        expect(track.children).toHaveLength(5);
        expect(parseFloat(reserve.style.width)).toBeCloseTo((400 / 1200) * 100);
        expect(track.lastElementChild).toBe(reserve);
        expect(reserve.previousElementSibling!.classList.contains("grow")).toBe(true);
        expect(bar.nextElementSibling!.lastElementChild!.textContent?.replace(/\s+/g, " ").trim()).toBe(
            `${s.legendReserveEmpty} 400`,
        );
        expect(bar.querySelector<HTMLElement>("[data-context-meter-fixed-warn]")!.style.left).toBe("40%");
        expect(bar.querySelector("[data-context-meter-summarize], [data-context-meter-lookahead]")).toBeNull();

        // Memory already larger than its reservation leaves no empty reserve and uses the sent amount in the scale.
        patchMessage(ref, "m1", {
            generationInfo: {
                context: report({ sections, input: 800, adjustment: 0, memory: { ...memory, reserved: 50 } }),
            },
        });
        flushSync();
        expect(reserve.style.width).toBe("0%");
        expect((track.firstElementChild as HTMLElement).style.width).toBe("37.5%");
        expect(bar.querySelector<HTMLElement>("[data-context-meter-fixed-warn]")!.style.left).toBe("60%");
        expect(bar.nextElementSibling!.textContent).not.toContain(s.legendReserveEmpty);

        patchMessage(ref, "m1", {
            generationInfo: {
                context: report({
                    sections,
                    input: 800,
                    adjustment: 0,
                    memory: { kind: "hypaV2", tokens: 100, coverage: "covered" },
                }),
            },
        });
        flushSync();
        expect(bar.querySelector("[data-context-meter-reserve]")).toBeNull();
        expect(track.children).toHaveLength(3);
    });

    describe("the dynamic section", () => {
        type Memory = NonNullable<ContextReport["memory"]>;
        const s = language.contextUsage;
        /** A report whose lorebook tail is `tail` tokens; `memory` is the memory it was sent with. */
        const sent = (tail: number, memory?: Pick<Memory, "kind" | "dynamic">) =>
            report({
                lore: { ...report().lore, cache: { mode: "split", card: 45, retained: 0, tail } },
                memory: memory && { tokens: 300, coverage: "covered", ...memory },
            });
        const show = (context: ContextReport) => {
            patchMessage(ref, "m1", { generationInfo: { context } });
            flushSync();
        };
        const block = () => panel()!.querySelector("[data-context-meter-dynamic]");
        /** The lorebook piece, the memory piece, and the total, each null while not shown. */
        const shown = () =>
            ["lore-tail", "memory-dynamic", "dynamic-total"].map(
                (part) =>
                    block()?.querySelector(`[data-context-meter-${part}]`)?.textContent?.replace(/\s+/g, " ").trim() ??
                    null,
            );
        const lore = (tokens: string) => `${s.sections.lorebook} ${s.tokens(tokens)}`;
        const structured = (tokens: string) => `${s.memoryKinds.structuredMemory} ${s.tokens(tokens)}`;

        it("lists each piece above 0 with the total, and no total while the memory piece is unknown", async () => {
            install([reply("m1", { context: sent(62, { kind: "structuredMemory", dynamic: 75 }) })]);
            render();
            await openPanel();
            expect(shown()).toEqual([lore("62"), structured("75"), s.tokens("137")]);
            const follows = (first: Element, second: Element) =>
                (first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
            expect(follows(panel()!.querySelector("[data-context-meter-sections]")!, block()!)).toBe(true);
            expect(follows(block()!, panel()!.querySelector("[data-context-meter-history]")!)).toBe(true);

            show(sent(0, { kind: "structuredMemory", dynamic: 75 }));
            expect(shown()).toEqual([null, structured("75"), s.tokens("75")]);
            // A reply stored before the count existed.
            show(sent(62, { kind: "structuredMemory" }));
            expect(shown()).toEqual([lore("62"), null, null]);
            for (const memory of [{ kind: "structuredMemory", dynamic: 0 }, { kind: "hypaV3" }, undefined] as const) {
                show(sent(62, memory));
                expect(shown(), JSON.stringify(memory)).toEqual([lore("62"), null, s.tokens("62")]);
                show(sent(0, memory));
                expect(block(), JSON.stringify(memory)).toBeNull();
            }
        });

        it("details the section from the last request's own report, as the prompt inspector does", async () => {
            const withSection = (dynamicSection: ContextDynamicSection, dynamic?: number) => ({
                ...sent(50, { kind: "structuredMemory", ...(dynamic === undefined ? {} : { dynamic }) }),
                dynamicSection,
            });
            const rows = () =>
                [
                    ...(block()?.querySelectorAll<HTMLElement>(
                        "[data-context-meter-dynamic-section] [data-dynamic-row]",
                    ) ?? []),
                ].map((row) => [row.dataset.dynamicRow, row.textContent?.trim()]);
            const expected = (context: ContextReport) =>
                dynamicSectionRows(dynamicSlotFigures(context)!).map((row) => [row.key, row.value]);
            const d = language.dynamicSectionReport;

            const patched = withSection(patchedSection, 130);
            install([reply("m1", { context: patched })]);
            render();
            await openPanel();
            expect(shown()).toEqual([lore("50"), structured("130"), s.tokens("180")]);
            expect(rows()).toEqual(expected(patched));
            expect(Object.fromEntries(rows())).toMatchObject({
                action: d.appended(3),
                patchCount: d.ofLimit("3", "20"),
                offLore: s.tokens("0"),
            });

            for (const section of [composedSection, offLoreSection, backLoreSection, compactedSection]) {
                const context = withSection(section, 130);
                show(context);
                expect(rows(), section.action).toEqual(expected(context));
            }
            expect(block()!.querySelector('[data-dynamic-row="compaction"]')?.textContent?.trim()).toBe(
                d.compactionValue("520", "150", "−370", 20),
            );

            // An older section and a memory count the report lacks show as such, never as 0.
            show(withSection(olderSection));
            expect(shown()).toEqual([lore("50"), null, null]);
            expect(Object.fromEntries(rows())).toMatchObject({ split: d.notRecorded, expiry: d.notRecorded });

            // A section compacted to nothing still has its block.
            const empty = { ...compactedSection, baseTokens: 0, loreTokens: 0 };
            show({ ...report(), dynamicSection: empty });
            expect(shown()).toEqual([null, null, s.tokens("0")]);
            expect(rows()).toEqual(expected({ ...report(), dynamicSection: empty }));
        });

        describe("a compaction a person made since the report", () => {
            const c = language.dynamicSectionCompaction;
            const usage = (patches: number, baseTokens: number, patchTokens: number) => ({
                patches,
                itemChanges: patches,
                baseTokens,
                patchTokens,
                staleTokens: 0,
            });
            const BEFORE = usage(3, 120, 60);
            const AFTER = usage(0, 100, 0);
            const held = (manual: boolean) => ({
                held: true,
                busy: false,
                stamp: manual ? "4:x" : "3:x",
                committedAt: 1_000,
                estimate: { sent: manual ? AFTER : BEFORE, compacted: AFTER, offLoreTokens: 0, cacheTtlMs: 300_000 },
                ...(manual ? { manual: { before: BEFORE, after: AFTER, at: 2_000 } } : {}),
                scheduled: false,
            });
            /** The server's state: whether a compaction is waiting for the next send. */
            let waiting = false;
            const gets = () =>
                mocks.authFetch.mock.calls.filter(
                    ([path, init]) =>
                        String(path).startsWith("/api/dynamic-section") && (init?.method ?? "GET") === "GET",
                );
            const serve = () =>
                mocks.authFetch.mockImplementation(async (path, init) => {
                    if (!String(path).startsWith("/api/dynamic-section")) return Response.json({}, { status: 404 });
                    if (init?.method === "POST") {
                        waiting = true;
                        return Response.json({ outcome: "compacted", preview: held(true) });
                    }
                    return Response.json(held(waiting));
                });
            const context = { ...sent(50, { kind: "structuredMemory", dynamic: 130 }), dynamicSection: patchedSection };
            const next = () =>
                panel()!.querySelector("[data-context-meter-compaction-next]")?.textContent?.trim() ?? null;
            const dynamicNext = () =>
                block()?.querySelector("[data-context-meter-dynamic-compacted]")?.textContent?.trim() ?? null;
            const measured = () => [
                panel()!
                    .querySelector("[data-context-meter-headline] > span")
                    ?.textContent?.replace(/\s+/g, " ")
                    .trim(),
                shown()[2],
            ];
            const toggle = async () => {
                chip()!.click();
                await settle();
            };

            it("shows the space freed beside the measured figures once the person compacts", async () => {
                waiting = false;
                serve();
                install([reply("m1", { context })]);
                render();
                await openPanel();
                const before = measured();
                expect(next()).toBeNull();
                expect(dynamicNext()).toBeNull();

                (panel()!.querySelector("[data-dynamic-compaction-open]") as HTMLButtonElement).click();
                await settle();
                (panel()!.querySelector("[data-dynamic-compaction-now]") as HTMLButtonElement).click();
                await settle();
                // 180 text tokens before, 100 after: 80 fewer on the next send, out of a budget of 800.
                expect(next()).toBe(c.meterNext("520", 65));
                expect(dynamicNext()).toBe(c.meterDynamic("100", "80"));
                expect(measured()).toEqual(before);
            });

            it("subtracts once however often the popover reopens, and stops at the next report", async () => {
                waiting = true;
                serve();
                install([reply("m1", { context })]);
                render();
                await openPanel();
                expect(next()).toBe(c.meterNext("520", 65));
                for (let i = 0; i < 2; i++) {
                    await toggle();
                    expect(panel()).toBeNull();
                    await toggle();
                    expect(next()).toBe(c.meterNext("520", 65));
                    expect(dynamicNext()).toBe(c.meterDynamic("100", "80"));
                }
                expect(gets().length).toBe(3);

                // The next send carried the compaction out; its report has its own figures.
                waiting = false;
                appendMessage(ref, reply("m2", { context: { ...context, dynamicSection: compactedSection } }) as any);
                await settle();
                expect(next()).toBeNull();
                expect(dynamicNext()).toBeNull();
                // A compaction made after the new report counts against that report.
                waiting = true;
                await toggle();
                await toggle();
                expect(next()).toBe(c.meterNext("520", 65));
            });
        });

        it("keeps the last request's memory piece after the chat's memory is turned off", async () => {
            install([reply("m1", { context: sent(62, { kind: "structuredMemory", dynamic: 75 }) })]);
            render();
            await openPanel();
            setMemory({ memoryMode: "structuredMemory", memoryEnabled: false });
            expect(memoryBlock()!.dataset.contextMeterMemoryNow).toBe("off");
            expect(shown()).toEqual([lore("62"), structured("75"), s.tokens("137")]);
        });

        it("separates dynamic tokens on the bar and legend with matching budget share", async () => {
            const make = (
                sections: ContextReport["sections"],
                tail: number,
                memory?: Pick<Memory, "kind" | "tokens" | "dynamic">,
                overrides: Partial<ContextReport> = {},
            ) =>
                report({
                    sections,
                    input: 800,
                    adjustment: 0,
                    lore: { ...report().lore, cache: { mode: "split", card: 40, retained: 0, tail } },
                    memory: memory && { coverage: "covered", ...memory },
                    ...overrides,
                });
            const barEntries = () =>
                [...(panel()!.querySelectorAll<HTMLElement>("[data-context-meter-bar] [data-bar-segment]") ?? [])].map(
                    (el) => [el.dataset.barSegment, parseFloat(el.style.width)],
                );
            const legendEntries = () =>
                [...(panel()!.querySelectorAll<HTMLElement>("[data-bar-legend]") ?? [])].map((el) => [
                    el.dataset.barLegend,
                    el.textContent?.replace(/\s+/g, " ").trim(),
                ]);

            install([
                reply("m1", {
                    context: make(
                        [
                            { kind: "main", tokens: 200 },
                            { kind: "lorebook", tokens: 100 },
                            { kind: "memory", tokens: 200 },
                            { kind: "history", tokens: 300 },
                        ],
                        60,
                        { kind: "structuredMemory", tokens: 200, dynamic: 40 },
                    ),
                }),
            ]);
            render();
            await openPanel();
            expect(barEntries()).toEqual([
                ["fixedRest", 25],
                ["lore", 5],
                ["memory", 20],
                ["dynamic", 12.5],
                ["history", 37.5],
            ]);
            expect(legendEntries()).toEqual([
                ["fixedRest", `${s.groups.fixedRest} 200`],
                ["lore", `${s.groups.lore} 40`],
                ["memory", `${s.groups.memory} 160`],
                ["dynamic", `${s.groups.dynamic} 100`],
                ["history", `${s.groups.history} 300`],
            ]);
            expect(
                panel()!.querySelector("[data-bar-segment='dynamic']")!.classList.contains("context-meter-dynamic"),
            ).toBe(true);
            expect(block()!.querySelector(".context-meter-dynamic")).not.toBeNull();
            expect(block()!.querySelector("[data-context-meter-dynamic-percent]")?.textContent?.trim()).toBe("13%");
            expect(
                panel()!.querySelector('[data-context-meter-sections] [data-section="lorebook"]')?.textContent,
            ).toContain(s.tokens("100"));
            expect(
                panel()!.querySelector('[data-context-meter-sections] [data-section="memory"]')?.textContent,
            ).toContain(s.tokens("200"));

            // Unsplit lorebook (< 5% of prompt budget) subtracts its tail from the fixed group.
            show(
                make(
                    [
                        { kind: "main", tokens: 200 },
                        { kind: "lorebook", tokens: 30 },
                        { kind: "history", tokens: 570 },
                    ],
                    25,
                ),
            );
            expect(barEntries()).toEqual([
                ["fixed", (205 / 800) * 100],
                ["dynamic", (25 / 800) * 100],
                ["history", (570 / 800) * 100],
            ]);
            expect(legendEntries()).toEqual([
                ["fixed", `${s.groups.fixed} 205`],
                ["dynamic", `${s.groups.dynamic} 25`],
                ["history", `${s.groups.history} 570`],
            ]);

            // Full dynamic lorebook stays out of `fixedRest` and drops its empty static segment.
            show(
                make(
                    [
                        { kind: "main", tokens: 200 },
                        { kind: "lorebook", tokens: 50 },
                        { kind: "history", tokens: 550 },
                    ],
                    50,
                ),
            );
            expect(barEntries()).toEqual([
                ["fixedRest", 25],
                ["dynamic", 6.25],
                ["history", 68.75],
            ]);

            // Unknown `memory.dynamic` plots the known lore tail on the bar without claiming a total in the legend.
            show(
                make(
                    [
                        { kind: "main", tokens: 200 },
                        { kind: "lorebook", tokens: 100 },
                        { kind: "memory", tokens: 200 },
                        { kind: "history", tokens: 300 },
                    ],
                    60,
                    { kind: "structuredMemory", tokens: 200 },
                ),
            );
            expect(barEntries()).toEqual([
                ["fixedRest", 25],
                ["lore", 5],
                ["memory", 25],
                ["dynamic", 7.5],
                ["history", 37.5],
            ]);
            expect(legendEntries().find(([kind]) => kind === "dynamic")).toEqual(["dynamic", s.groups.dynamic]);
            expect(block()!.querySelector("[data-context-meter-dynamic-total]")).toBeNull();
            expect(block()!.querySelector("[data-context-meter-dynamic-percent]")).toBeNull();

            // Missing owning sections clamp the dynamic bar segment to 0 while keeping reported text.
            show(make([{ kind: "main", tokens: 200 }], 60, { kind: "structuredMemory", tokens: 0, dynamic: 40 }));
            expect(barEntries()).toEqual([["fixed", 25]]);
            expect(shown()).toEqual([lore("60"), structured("40"), s.tokens("100")]);
        });
    });

    it("shows the HypaV3 budget row only with a budget, else the memory line, with the coverage text", async () => {
        install([reply("m1", { context: trimmed({ memory: { kind: "hypaV3", tokens: 300, coverage: "gap" } }) })]);
        render();
        let opened = await openPanel();
        let memory = opened.querySelector("[data-context-meter-memory]")!;
        expect(memory.textContent).toContain(language.contextUsage.memoryLine("HypaV3", "300"));
        expect(opened.querySelector("[data-context-meter-coverage]")!.textContent).toBe(
            language.contextUsage.coverageGap,
        );
        chip()!.click();
        flushSync();
        expect(panel()).toBeNull();

        patchMessage(ref, "m1", {
            generationInfo: {
                context: trimmed({ memory: { kind: "hypaV3", tokens: 300, budget: 500, coverage: "covered" } }),
            },
        });
        flushSync();
        opened = await openPanel();
        memory = opened.querySelector("[data-context-meter-memory]")!;
        expect(memory.textContent).toContain(language.contextUsage.memoryBudget("HypaV3"));
        expect(memory.textContent).toContain("300 / 500");
        expect(memory.textContent).not.toContain(language.contextUsage.memoryLine("HypaV3", "300"));
        expect(opened.querySelector("[data-context-meter-coverage]")!.textContent).toBe(
            language.contextUsage.coverageCovered,
        );
        // What was left out is a fact about the past: it sits under the totals, before the memory.
        const omittedLine = opened.querySelector("[data-context-meter-omitted]")!;
        expect(omittedLine.compareDocumentPosition(memory) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it("leaves out the coverage text when no history was left out", async () => {
        install([reply("m1", { context: report({ memory: { kind: "hypaV3", tokens: 0, coverage: "covered" } }) })]);
        render();
        const opened = await openPanel();
        expect(opened.querySelector("[data-context-meter-memory]")).not.toBeNull();
        expect(opened.querySelector("[data-context-meter-coverage]")).toBeNull();
        expect(opened.textContent).not.toContain(language.contextUsage.coverageCovered);
    });

    it("shows the reported budget reductions in the chip, summary and memory breakdown only while present", async () => {
        const s = language.contextUsage;
        const memory = { kind: "hypaV3", tokens: 50, budget: 400, coverage: "covered" } as const;
        const budgetReduced = [
            { field: "memory", configured: 6000, applied: 400 },
            { field: "headroom", configured: 2000, applied: 0 },
            { field: "extra", configured: 1000, applied: 400 },
        ] satisfies NonNullable<ContextReport["memory"]>["budgetReduced"];
        const lines = budgetReduced.map(({ field, configured, applied }) =>
            s.budgetReducedValue(s.budgetReducedFields[field], configured.toLocaleString(), applied.toLocaleString()),
        );
        install([reply("m1", { context: trimmed({ memory }) })]);
        render();
        const opened = await openPanel();
        const absent = () => {
            expect(chip()!.querySelector("[data-context-meter-memory-reduced]")).toBeNull();
            expect(chipText()).not.toContain(s.memoryReduced);
            for (const attribute of ["aria-label", "title"]) {
                expect(chip()!.getAttribute(attribute)).not.toContain(s.memoryReducedSummary);
            }
            expect(opened.querySelector("[data-context-meter-budget-reduced]")).toBeNull();
            expect(opened.textContent).not.toContain(s.budgetReducedNote);
            for (const line of lines) {
                expect(opened.textContent).not.toContain(line);
            }
        };
        absent();

        patchMessage(ref, "m1", {
            generationInfo: { context: trimmed({ memory: { ...memory, budgetReduced } }) },
        });
        flushSync();
        const mark = chip()!.querySelector("[data-context-meter-memory-reduced]")!;
        expect(mark).not.toBeNull();
        expect(mark.textContent?.trim()).toBe(s.memoryReduced);
        expect(mark.classList.contains("text-danger-500")).toBe(true);
        for (const attribute of ["aria-label", "title"]) {
            expect(chip()!.getAttribute(attribute)).toContain(s.memoryReducedSummary);
        }
        const block = opened.querySelector("[data-context-meter-memory] [data-context-meter-budget-reduced]")!;
        expect(block).not.toBeNull();
        expect(block.classList.contains("text-danger-500")).toBe(true);
        expect([...block.children].map((line) => line.textContent?.trim())).toEqual([s.budgetReducedNote, ...lines]);

        patchMessage(ref, "m1", { generationInfo: { context: trimmed({ memory }) } });
        flushSync();
        absent();
    });

    it("splits the history left out into summarized and unsummarized tags, replacing the coverage sentence", async () => {
        const memory = {
            kind: "hypaV3" as const,
            tokens: 50,
            budget: 200,
            coverage: "gap" as const,
            summarized: 1,
            reserved: 200,
            summarizeIn: 70,
            lookaheadIn: 20,
        };
        const sections: ContextReport["sections"] = [
            { kind: "main", tokens: 100 },
            { kind: "history", tokens: 400 },
            { kind: "description", tokens: 30 },
            { kind: "memory", tokens: 50 },
        ];
        install([reply("m1", { context: trimmed({ sections, memory }) })]);
        render();
        let opened = await openPanel();
        const tags = () =>
            [...opened.querySelectorAll("[data-context-meter-omitted-tags] [data-tone]")].map((tag) => [
                tag.getAttribute("data-tone"),
                tag.textContent,
            ]);
        // One of the two messages left out is summarized, the other is not.
        expect(opened.querySelector("[data-context-meter-omitted]")!.textContent).toBe(
            language.contextUsage.historyOmitted(2, "300"),
        );
        expect(tags()).toEqual([
            ["memory", language.contextUsage.omittedSummarized(1)],
            ["warn", language.contextUsage.omittedUnsummarized(1)],
        ]);
        // The split replaces the coverage sentence.
        expect(opened.querySelector("[data-context-meter-coverage]")).toBeNull();
        expect(opened.textContent).not.toContain(language.contextUsage.coverageGap);
        chip()!.click();
        flushSync();

        // Every message left out is summarized: one tag.
        patchMessage(ref, "m1", {
            generationInfo: { context: trimmed({ sections, memory: { ...memory, summarized: 2 } }) },
        });
        flushSync();
        opened = await openPanel();
        expect(tags()).toEqual([["memory", language.contextUsage.omittedSummarized(2)]]);
    });
});

/** The chip's text with a live task's mark after the memory word, just before the percentage that ends `plain`. */
const withTask = (plain: string, word: string) => {
    const at = plain.lastIndexOf(" · ");
    return at < 0 ? `${word} · ${plain}` : `${plain.slice(0, at)} · ${word}${plain.slice(at)}`;
};

describe("the background summary task", () => {
    const hypaReport = () => trimmed({ memory: { kind: "hypaV3", tokens: 300, coverage: "gap" } });

    it("puts a running writer in place of a pending, recorded, or failed memory word, and after any other word", () => {
        install([reply("m1", { context: report() })], { memoryMode: "structuredMemory", memoryEnabled: true });
        render();
        const s = language.contextUsage;
        const tokens = s.tokens("137");
        const running = s.writerTask.running(4, 23);
        taskFrame({ ...live("running", 4, 23), kind: "structuredMemory" });
        for (const state of ["recorded", "pending", "failed", "paused", "notAutomatic"] as const) {
            patchMessage(ref, "m1", {
                generationInfo: {
                    context: report({
                        memory: { kind: "structuredMemory", tokens: 137, coverage: "covered", writer: { state } },
                    }),
                },
            });
            flushSync();
            const word = language.structuredMemory.meter.status[state];
            expect(chipText(), state).toBe(
                state === "recorded" || state === "pending" || state === "failed"
                    ? `3 turns · ${tokens} · ${running} · 75%`
                    : `3 turns · ${tokens} · ${word} · ${running} · 75%`,
            );
            // The running task retries what the failed run left unrecorded, so the label drops that word too.
            const label = chip()!.getAttribute("aria-label")!;
            if (state === "failed") {
                expect(label).not.toContain(word);
                expect(label).toBe(
                    s.chipLabel(
                        `${s.memorySummary("3 turns", s.memoryKinds.structuredMemory, tokens)}; ${s.taskSummary(running)}`,
                    ),
                );
            } else {
                expect(label, state).toContain(word);
            }
        }
    });

    it("words a writer task's chip, label, and popover as recording", async () => {
        install([reply("m1", { context: hypaReport() })]);
        render();
        const plain = chipText();
        const s = language.contextUsage;
        const writer = s.writerTask;
        const expectWriterBlock = (tone: string, ...notes: string[]) => {
            const block = taskBlock()!;
            expect(block.dataset.tone).toBe(tone);
            for (const text of [writer.title, ...notes]) {
                expect(block.textContent).toContain(text);
            }
            for (const text of [
                s.taskTitle,
                s.taskQueued,
                s.taskRunning(3, 8),
                s.taskRunningUnknown,
                s.taskLiveNote,
                s.taskDone,
                s.taskFailed,
            ]) {
                expect(block.textContent).not.toContain(text);
            }
        };

        for (const [status, word, summaryWord] of [
            [live("queued"), writer.queued, s.taskQueued],
            [live("running"), writer.runningUnknown, s.taskRunningUnknown],
            [live("running", 3, 8), writer.running(3, 8), s.taskRunning(3, 8)],
        ] as const) {
            taskFrame({ ...status, kind: "structuredMemory" });
            expect(chipText()).toBe(withTask(plain!, word));
            expect(chip()!.getAttribute("aria-label")).toContain(s.taskSummary(word));
            expect(chip()!.getAttribute("aria-label")).not.toContain(s.taskSummary(summaryWord));
            if (!panel()) await openPanel();
            expectWriterBlock("live", word, writer.liveNote);
        }

        taskFrame(ended("done", { kind: "structuredMemory", lastCommittedRevision: "r2" }));
        expect(chipText()).toBe(plain);
        expectWriterBlock("done", writer.done);

        taskFrame({ ...live("running", 3, 8), kind: "structuredMemory", taskId: "t2" });
        taskFrame({ ...ended("failed", { kind: "structuredMemory", error: "upstream 429" }), taskId: "t2" });
        expect(chipText()).toBe(withTask(plain!, writer.failedMark));
        expect(chip()!.getAttribute("aria-label")).toContain(s.taskSummary(writer.failedMark));
        expectWriterBlock("failed", writer.failed);
    });

    it("marks the line while the chat's task is queued or runs, with its count once the total is known", () => {
        install([reply("m1", { context: hypaReport() })]);
        render();
        const plain = chipText();
        expect(target.querySelector("[data-context-meter-task-mark]")).toBeNull();

        taskFrame(live("queued"));
        expect(chipText()).toBe(withTask(plain!, language.contextUsage.taskQueued));
        expect(chip()!.getAttribute("aria-label")).toContain(
            `; ${language.contextUsage.taskSummary(language.contextUsage.taskQueued)}`,
        );
        taskFrame(live("running"));
        expect(chipText()).toBe(withTask(plain!, language.contextUsage.taskRunningUnknown));
        taskFrame(live("running", 3, 8));
        expect(chipText()).toBe(withTask(plain!, language.contextUsage.taskRunning(3, 8)));
        expect(chip()!.getAttribute("aria-label")).toContain(
            language.contextUsage.taskSummary(language.contextUsage.taskRunning(3, 8)),
        );

        taskFrame(ended("cancelled"));
        expect(chipText()).toBe(plain);
        expect(chip()!.getAttribute("aria-label")).not.toContain(language.contextUsage.taskSummary(""));
    });

    it("ignores another chat's task", () => {
        install([reply("m1", { context: hypaReport() })]);
        render();
        const plain = chipText();
        taskFrame(live("running", 1, 4), { chaId: "c", chatId: "other" });
        expect(chipText()).toBe(plain);
    });

    it("shows the running task in the popover, above the last reply's breakdown", async () => {
        install([reply("m1", { context: hypaReport() })]);
        render();
        taskFrame(live("running", 3, 8));
        const opened = await openPanel();
        const block = taskBlock()!;
        expect(block.dataset.tone).toBe("live");
        expect(block.textContent).toContain(language.contextUsage.taskRunning(3, 8));
        expect(block.textContent).toContain(language.contextUsage.taskLiveNote);
        // Before the headline, so it does not read as part of the report.
        expect(
            block.compareDocumentPosition(opened.querySelector("[data-context-meter-headline]")!) &
                Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
        taskFrame(live("running", 4, 8));
        expect(taskBlock()!.textContent).toContain(language.contextUsage.taskRunning(4, 8));
    });

    it("after a task it saw run commits, says the summaries are stored until the report changes", async () => {
        install([reply("m1", { context: hypaReport() })]);
        render();
        taskFrame(live("running", 3, 8));
        taskFrame(ended("done", { terminalRevision: null, lastCommittedRevision: "r2" }));
        expect(target.querySelector("[data-context-meter-task-mark]")).toBeNull();
        await openPanel();
        expect(taskBlock()!.dataset.tone).toBe("done");
        expect(taskBlock()!.textContent).toContain(language.contextUsage.taskDone);

        appendMessage(ref, reply("m2", { context: hypaReport() }) as any);
        flushSync();
        expect(taskBlock()).toBeNull();
        // The newer reply ended the notice: removing it does not bring the notice back.
        removeMessages(ref, ["m2"]);
        flushSync();
        expect(taskBlock()).toBeNull();
    });

    it("ends the notice when a continue rewrites the same reply's report", async () => {
        install([reply("m1", { context: hypaReport() })]);
        render();
        taskFrame(live("running", 3, 8));
        taskFrame(ended("done", { lastCommittedRevision: "r2" }));
        await openPanel();
        expect(taskBlock()!.dataset.tone).toBe("done");
        patchMessage(ref, "m1", { generationInfo: { context: hypaReport() } });
        flushSync();
        expect(taskBlock()!.dataset.tone).toBe("done");
        patchMessage(ref, "m1", {
            generationInfo: {
                context: trimmed({ input: 700, memory: { kind: "hypaV3", tokens: 300, coverage: "gap" } }),
            },
        });
        flushSync();
        expect(taskBlock()).toBeNull();
    });

    it("says nothing of a finished task it did not see run, or one that committed nothing", async () => {
        install([reply("m1", { context: hypaReport() })]);
        render();
        taskFrame(ended("done", { lastCommittedRevision: "r2" }));
        await openPanel();
        expect(taskBlock()).toBeNull();

        taskFrame({ ...live("running", 0, 2), taskId: "t2" });
        taskFrame({ ...ended("done"), taskId: "t2" });
        expect(taskBlock()).toBeNull();
    });

    it("reports a failed task with its error and a way to the memory settings", async () => {
        install([reply("m1", { context: hypaReport() })]);
        render();
        const plain = chipText();
        taskFrame(ended("failed", { error: "upstream 429" }));
        // The line says so too: nothing else on it tells that the summaries stopped.
        expect(target.querySelector("[data-context-meter-task-mark]")).toBeNull();
        const failed = target.querySelector<HTMLElement>("[data-context-meter-task-failed]")!;
        expect(failed.textContent?.trim()).toBe(language.contextUsage.taskFailedMark);
        expect(failed.classList.contains("text-danger-500")).toBe(true);
        expect(chipText()).toBe(withTask(plain!, language.contextUsage.taskFailedMark));
        expect(chip()!.getAttribute("aria-label")).toContain(
            `; ${language.contextUsage.taskSummary(language.contextUsage.taskFailedMark)}`,
        );
        await openPanel();
        const block = taskBlock()!;
        expect(block.dataset.tone).toBe("failed");
        expect(block.textContent).toContain(language.contextUsage.taskFailed);
        expect(block.querySelector("[data-context-meter-task-error]")!.textContent).toBe("upstream 429");
        block.querySelector<HTMLButtonElement>("[data-context-meter-task-settings]")!.click();
        flushSync();
        expect(get(settingsOpen)).toBe(true);
        expect(get(SettingsMenuIndex)).toBe(MEMORY_SETTINGS_MENU);
        expect(panel()).toBeNull();
    });

    it("puts a failed writer in place of the report's failed word, and after any other word", () => {
        install([reply("m1", { context: report() })], { memoryMode: "structuredMemory", memoryEnabled: true });
        render();
        const tokens = language.contextUsage.tokens("137");
        const failedMark = language.contextUsage.writerTask.failedMark;
        taskFrame(ended("failed", { kind: "structuredMemory", error: "upstream 429" }));
        for (const state of ["failed", "pending", "paused"] as const) {
            patchMessage(ref, "m1", {
                generationInfo: {
                    context: report({
                        memory: { kind: "structuredMemory", tokens: 137, coverage: "covered", writer: { state } },
                    }),
                },
            });
            flushSync();
            expect(chipText(), state).toBe(
                state === "failed"
                    ? `3 turns · ${tokens} · ${failedMark} · 75%`
                    : `3 turns · ${tokens} · ${language.structuredMemory.meter.status[state]} · ${failedMark} · 75%`,
            );
        }
    });

    it("clears the failed writer from the chip and open manifest on a health update alone", async () => {
        const failed = {
            context: report({
                memory: {
                    kind: "structuredMemory",
                    tokens: 137,
                    budget: 500,
                    coverage: "covered",
                    writer: { state: "failed" },
                },
            }),
        };
        const facts = {
            paused: false,
            lastRunFailed: true,
            storedStale: 0,
            pendingRepairs: 0,
            pendingPatches: 3,
            unsupportedSections: 0,
            overBudgetSections: 0,
        };
        const chip = (word: string) => `3 turns · ${language.contextUsage.tokens("137")} · ${word} · 75%`;
        install([reply("m1", failed)], { memoryMode: "structuredMemory", memoryEnabled: true });
        selectCharacter(ref.chaId);
        selectChat(ref.chaId, ref.chatId);
        onTestFinished(() => selectCharacter(null));
        render();
        expect(chipText()).toBe(chip(language.structuredMemory.meter.status.failed));
        noteMemoryHealth(ref, facts);
        const opened = await openPanel();
        const writer = () =>
            opened.querySelector<HTMLElement>("[data-memory-manifest-writer]")?.dataset.memoryManifestWriter;
        expect(chipText()).toBe(chip(language.structuredMemory.meter.status.failed));
        expect(writer()).toBe("failed");

        // Repairing the failure can leave pending page updates and no new reply or receipt.
        noteMemoryHealth(ref, { ...facts, lastRunFailed: false });
        flushSync();
        expect(chipText()).toBe(chip(language.contextUsage.memoryOn));
        expect(opened.querySelector("[data-memory-manifest]")).not.toBeNull();
        expect(writer()).toBeUndefined();

        patchMessage(ref, "m1", { generationInfo: { ...failed, memory: { state: "recorded", eventId: "e" } } });
        flushSync();
        expect(chipText()).toBe(chip(language.structuredMemory.meter.status.recorded));
        expect(writer()).toBe("recorded");
    });

    it("shows on a legacy fallback too", async () => {
        install([reply("m1", { inputTokens: 600, maxContext: 1000 })]);
        render();
        taskFrame(live("queued"));
        expect(chipText()).toBe(`${language.contextUsage.taskQueued} · 60%`);
        await openPanel();
        expect(taskBlock()!.dataset.tone).toBe("live");
    });

    it("cancels a live background task from the popover, keeps focus inside the panel, and stays reachable without memory or a report", async () => {
        install([{ chatId: "u1", role: "user", data: "hello" }], { memoryMode: "hypaV3", memoryEnabled: true });
        render();
        taskFrame(live("running", 2, 5));
        // Unsetting memory mode leaves no report and no configured memory, yet the live task stays reachable.
        setChatMeta(ref, {}, ["memoryMode"]);
        flushSync();
        expect(chip()).not.toBeNull();
        expect(chipText()).toBe(language.contextUsage.taskRunning(2, 5));
        expect(chip()!.getAttribute("aria-label")).toBe(
            language.contextUsage.chipLabelNoReply(
                language.contextUsage.taskSummary(language.contextUsage.taskRunning(2, 5)),
            ),
        );

        const opened = await openPanel();
        const cancelButton = () => opened.querySelector<HTMLButtonElement>("[data-context-meter-task-cancel]");
        expect(cancelButton()?.textContent?.trim()).toBe(language.memoryTasks.cancel);
        expect(cancelButton()!.disabled).toBe(false);

        let resolveCancel!: (response: Response) => void;
        mocks.authFetch.mockImplementationOnce(
            () =>
                new Promise<Response>((resolve) => {
                    resolveCancel = resolve;
                }),
        );
        cancelButton()!.focus();
        cancelButton()!.click();
        flushSync();

        expect(cancelButton()!.disabled).toBe(true);
        expect(document.activeElement).toBe(opened);
        await settle();
        expect(mocks.authFetch).toHaveBeenCalledWith(
            `${MEMORY_TASKS_PATH}/c/k`,
            expect.objectContaining({ method: "DELETE" }),
        );
        expect(cancelButton()!.disabled).toBe(true);

        resolveCancel(Response.json({ cancelled: true }, { status: 200 }));
        await settle();
        expect(panel()).not.toBeNull();
        expect(document.activeElement).toBe(opened);

        // Once the task ends, a chat with a report keeps the popover open and focused even after the task block unmounts.
        await unmountMeters();
        install([reply("m1", { context: hypaReport() })], { memoryMode: "structuredMemory", memoryEnabled: true });
        render();
        taskFrame({ ...live("queued"), kind: "structuredMemory", taskId: "t2" });
        const secondPanel = await openPanel();
        const secondCancel = secondPanel.querySelector<HTMLButtonElement>("[data-context-meter-task-cancel]")!;
        mocks.authFetch.mockResolvedValueOnce(Response.json({ cancelled: true }, { status: 200 }));
        secondCancel.focus();
        secondCancel.click();
        await settle();
        taskFrame({ ...ended("cancelled"), kind: "structuredMemory", taskId: "t2" });
        await settle();
        expect(panel()).toBe(secondPanel);
        expect(taskBlock()).toBeNull();
        expect(document.activeElement).toBe(secondPanel);
    });

    it("alerts on a refused or failed cancel from the popover and stays quiet on epoch mismatch", async () => {
        install([reply("m1", { context: hypaReport() })]);
        render();
        taskFrame(live("running", 1, 3));
        const opened = await openPanel();
        const cancel = () => opened.querySelector<HTMLButtonElement>("[data-context-meter-task-cancel]")!;
        vi.mocked(alertError).mockClear();

        mocks.authFetch.mockResolvedValueOnce(
            Response.json({ error: "Memory tasks are not enabled", reason: "notEnabled" }, { status: 503 }),
        );
        cancel().click();
        await settle();
        expect(alertError).toHaveBeenLastCalledWith(language.memoryTasks.notEnabled);

        mocks.authFetch.mockRejectedValueOnce(new Error("network down"));
        cancel().click();
        await settle();
        expect(alertError).toHaveBeenLastCalledWith(language.memoryTasks.cancelFailed("network down"));

        const callsBeforeEpoch = vi.mocked(alertError).mock.calls.length;
        mocks.authFetch.mockResolvedValueOnce(
            Response.json({ error: "EpochMismatch", epoch: "next" }, { status: 412 }),
        );
        cancel().click();
        await settle();
        expect(alertError).toHaveBeenCalledTimes(callsBeforeEpoch);
    });
});
