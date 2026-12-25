// @vitest-environment happy-dom

import { chatWindowFixture } from "src/ts/storage/tests/chatWindowFixture";
import { unmountMeters } from "./tests/contextMeterHarness";
import { flushSync } from "svelte";
import { get } from "svelte/store";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ContextReport } from "../../../shared/contextReport.ts";

const mocks = vi.hoisted(() => ({
    authFetch: vi.fn<typeof import("src/ts/storage/serverAuth").authFetch>(),
}));

vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());
vi.mock("src/ts/storage/serverAuth", async () =>
    (await import("src/ts/storage/tests/serverAuthMock")).createServerAuthMock({ authFetch: mocks.authFetch }),
);

import { language } from "src/lang";
import { doingAlert } from "src/ts/alert";
import { currentJump } from "src/ts/setting/settingJump.svelte";
import { INTERACTION_SETTINGS_MENU } from "src/ts/settingsMenu";
import { forgetCharacter, findChat, patchMessage, removeMessages, setChatMeta } from "src/ts/storage/chatStore.svelte";
import { settings } from "src/ts/storage/settingsViews.svelte";
import { SettingsMenuIndex, settingsOpen } from "src/ts/stores.svelte";
import { mountDraftBox } from "src/ts/tests/draftBox";
import {
    CHIP,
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
} from "./tests/contextMeterHarness";

// `ContextMeter.svelte` over the real chat module and settings views: the chip reads the open chat's
// newest valid `generationInfo.context`, else the newest legacy token counts; the popover is
// portaled to the body, positioned from the chip's rectangle (stubbed here: happy-dom has no
// layout), and closed by Escape, an outside pointer, focus leaving, its source disappearing, or
// the chip leaving the viewport. The settings link records a real settings jump.
setupContextMeter();

const outside = () => {
    const other = document.createElement("button");
    document.body.appendChild(other);
    return other;
};

function pointerdown(element: Element) {
    element.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    flushSync();
}
function focusout(element: Element, relatedTarget: Element | null) {
    element.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget }));
    flushSync();
}
const sectionRows = () =>
    [...(panel()?.querySelectorAll<HTMLElement>("[data-context-meter-sections] li") ?? [])].map((row) => [
        row.dataset.section,
        row.textContent?.replace(/\s+/g, " ").trim(),
    ]);

describe("the chip", () => {
    it("shows the kept count and the share of the prompt budget while all eligible history was kept", () => {
        install([reply("m1", { inputTokens: 600, maxContext: 1000, context: report() })]);
        render();
        expect(chipText()).toBe("3 turns · 75%");
        expect(chip()!.classList.contains("text-danger-500")).toBe(false);
        expect(chip()!.getAttribute("aria-label")).toBe(
            language.contextUsage.chipLabel(language.contextUsage.fullSummary(75)),
        );
    });

    it("shows the kept count in the turn unit once history was trimmed, and follows the unit setting", () => {
        install([reply("m1", { context: trimmed() })]);
        render();
        expect(chipText()).toBe("2 turns · 75%");
        settings.ui.contextMeterTurnUnit = "message";
        flushSync();
        expect(chipText()).toBe("4 messages · 75%");
    });

    it("with memory, shows the kept count and the coverage, and names the memory kind in its label", () => {
        const cases = [
            ["covered", language.contextUsage.summarized],
            ["gap", language.contextUsage.gap],
            ["unknown", language.contextUsage.memoryOn],
        ] as const;
        install([reply("m1", { context: trimmed({ memory: { kind: "hypaV3", tokens: 300, coverage: "covered" } }) })]);
        render();
        for (const [coverage, note] of cases) {
            patchMessage(ref, "m1", {
                generationInfo: { context: trimmed({ memory: { kind: "hypaV3", tokens: 300, coverage } }) },
            });
            flushSync();
            expect(chipText(), coverage).toBe(`2 turns · ${note} · 75%`);
            expect(chip()!.getAttribute("aria-label"), coverage).toContain(`2 turns, HypaV3 ${note}`);
            expect(memoryWord()!.textContent, coverage).toBe(note);
            expect(memoryWord()!.classList.contains("text-danger-500"), coverage).toBe(coverage === "gap");
        }
    });

    it("with memory and no history left out, does not call the history summarized", () => {
        // HypaV3 reports "covered" when no history was trimmed, before any summary exists.
        install([reply("m1", { context: report({ memory: { kind: "hypaV3", tokens: 0, coverage: "covered" } }) })]);
        render();
        expect(chipText()).toBe(`3 turns · ${language.contextUsage.memoryOn} · 75%`);
        expect(chip()!.getAttribute("aria-label")).not.toContain(language.contextUsage.summarized);
    });

    it("takes the danger tone only when the fixed share exceeds the warning level", () => {
        // Fixed sections 480 of the 800 budget: exactly 60%.
        const sections = [
            { kind: "main", tokens: 480 },
            { kind: "history", tokens: 100 },
        ] as const;
        install([reply("m1", { context: report({ sections: [...sections], input: 580 }) })]);
        render();
        expect(chip()!.classList.contains("text-danger-500")).toBe(false);
        expect(chip()!.getAttribute("aria-label")).not.toContain(language.contextUsage.fixedWarnSummary);
        expect(chipText()).toBe("3 turns · 73%");
        settings.ui.contextMeterFixedWarn = 59;
        flushSync();
        expect(chipText()).toBe("3 turns · 73% · fixed 60%");
        expect(chip()!.classList.contains("text-danger-500")).toBe(true);
        expect(chip()!.classList.contains("text-textcolor2")).toBe(false);
        expect(chip()!.getAttribute("aria-label")).toContain(language.contextUsage.fixedWarnSummary);
    });

    it("falls back to the legacy token counts when no message has a readable report", async () => {
        // The newest reply's report is unreadable (`v: 2`), so its own legacy numbers are used.
        install([
            reply("m1", { inputTokens: 900, maxContext: 1000 }),
            reply("m2", { inputTokens: 300, maxContext: 1000, context: { v: 2 } }),
        ]);
        render();
        expect(chipText()).toBe("30%");
        const opened = await openPanel();
        expect(opened.textContent).toContain(language.contextUsage.legacyNote);
        expect(opened.textContent).toContain(language.contextUsage.input("300", "1,000"));
    });

    it("prefers an older valid report over a newer reply with only legacy counts", () => {
        install([
            reply("m1", { inputTokens: 600, maxContext: 1000, context: trimmed() }),
            reply("m2", { inputTokens: 300, maxContext: 1000 }),
        ]);
        render();
        expect(chipText()).toBe("2 turns · 75%");
    });

    it("rejects negative legacy input and needs a positive context size", () => {
        install([reply("m1", { inputTokens: -5, maxContext: 1000 }), reply("m2", { inputTokens: 10, maxContext: 0 })]);
        render();
        expect(chip()).toBeNull();
    });

    it("is absent without any token information or while the meter is off", () => {
        install([reply("m1")]);
        render();
        expect(chip()).toBeNull();
        patchMessage(ref, "m1", { generationInfo: { context: report() } });
        flushSync();
        expect(chip()).not.toBeNull();
        settings.ui.contextMeter = false;
        flushSync();
        expect(chip()).toBeNull();
        settings.ui.contextMeter = true;
        flushSync();
        expect(chip()).not.toBeNull();
    });
});

describe("the popover", () => {
    it.each(["toolSchemas", "interceptions"] as const)(
        "shows positive %s separately and includes them in the occupied count and percentage",
        async (kind) => {
            const label = language.contextUsage[kind];
            install([reply("m1", { context: report({ [kind]: 120 }) })]);
            render();
            const opened = await openPanel();
            const headline = () => opened.querySelector("span.text-lg.font-semibold")!;
            expect(headline().textContent).toBe("720");
            expect(headline().nextElementSibling!.textContent?.trim()).toBe(
                language.contextUsage.inputOfBudget("800", 90),
            );
            expect(chipText()).toContain("90%");
            expect(sectionRows()).toContainEqual([kind, `${label} 120 tokens 15%`]);

            // Both request additions occupy space, independently of message input.
            patchMessage(ref, "m1", { generationInfo: { context: report({ toolSchemas: 40, interceptions: 120 }) } });
            flushSync();
            expect(headline().textContent).toBe("760");
            expect(headline().nextElementSibling!.textContent?.trim()).toBe(
                language.contextUsage.inputOfBudget("800", 95),
            );
            expect(chipText()).toContain("95%");

            for (const count of [0, undefined]) {
                patchMessage(ref, "m1", { generationInfo: { context: report({ [kind]: count }) } });
                flushSync();
                expect(headline().textContent).toBe("600");
                expect(headline().nextElementSibling!.textContent?.trim()).toBe(
                    language.contextUsage.inputOfBudget("800", 75),
                );
                expect(chipText()).toContain("75%");
                expect(sectionRows().map(([kind]) => kind)).toEqual(["history", "main", "description"]);
                expect(opened.textContent).not.toContain(label);
            }
        },
    );

    it("uses the prompt budget in the headline and falls back when the reply consumes it", async () => {
        const s = language.contextUsage;
        install([reply("m1", { context: report() })]);
        render();
        const opened = await openPanel();
        const input = opened.querySelector("span.text-lg.font-semibold")!;
        expect(input.textContent).toBe("600");
        expect(input.nextElementSibling!.textContent?.trim()).toBe(s.inputOfBudget("800", 75));
        const terms = input.parentElement!.nextElementSibling!;
        expect(terms.textContent).toBe(s.budgetFrom("1,000", "200"));
        expect(terms.classList.contains("text-textcolor2")).toBe(true);
        expect(opened.textContent).not.toContain(s.input("600", "1,000"));

        for (const maxResponse of [1000, 1200]) {
            patchMessage(ref, "m1", { generationInfo: { context: report({ maxResponse }) } });
            flushSync();
            expect(opened.querySelector("span.text-lg.font-semibold")).toBeNull();
            expect(opened.textContent).toContain(s.input("600", "1,000"));
            expect(opened.textContent).toContain(s.noBudget);
            expect(opened.textContent).not.toContain(s.budgetFrom("1,000", maxResponse.toLocaleString()));
        }
    });

    it("groups the composition and legend as fixed, memory, history and warns on the fixed share", async () => {
        const s = language.contextUsage;
        const sections: ContextReport["sections"] = [
            { kind: "history", tokens: 400 },
            { kind: "main", tokens: 270 },
            { kind: "memory", tokens: 100 },
            { kind: "description", tokens: 30 },
        ];
        install([reply("m1", { context: report({ sections, input: 820 }) })]);
        render();
        const opened = await openPanel();
        const bar = opened.querySelector("[data-context-meter-bar]")!;
        const segments = () => [...bar.querySelector<HTMLElement>(".h-3")!.children] as HTMLElement[];
        const legend = () =>
            [...bar.nextElementSibling!.children].map((entry) => entry.textContent?.replace(/\s+/g, " ").trim());
        expect(segments().map((segment) => segment.style.width)).toEqual(["37.5%", "12.5%", "50%"]);
        for (const [index, color] of ["bg-neutral-400", "bg-meter-memory", "bg-primary-500"].entries()) {
            expect(segments()[index].classList.contains(color)).toBe(true);
            expect(bar.nextElementSibling!.children[index].firstElementChild!.classList.contains(color)).toBe(true);
        }
        expect(legend()).toEqual([`${s.groups.fixed} 300`, `${s.groups.memory} 100`, `${s.groups.history} 400`]);
        const tick = bar.querySelector<HTMLElement>("[data-context-meter-fixed-warn]")!;
        expect(tick.style.left).toBe("60%");
        expect(tick.classList.contains("bg-danger-500")).toBe(false);
        expect(opened.querySelector("[data-context-meter-reserve]")).toBeNull();
        const fixed = opened.querySelector("[data-context-meter-fixed]")!;
        expect(fixed.textContent?.trim()).toBe(s.fixedShare(38));
        expect(fixed.classList.contains("text-danger-500")).toBe(false);
        expect(fixed.querySelector('[aria-hidden="true"]')).toBeNull();
        for (const row of opened.querySelectorAll<HTMLElement>("[data-context-meter-sections] li")) {
            const color =
                row.dataset.section === "memory"
                    ? "bg-meter-memory"
                    : row.dataset.section === "history"
                      ? "bg-primary-500"
                      : "bg-neutral-400";
            expect(row.firstElementChild!.classList.contains(color), row.dataset.section).toBe(true);
        }

        settings.ui.contextMeterFixedWarn = 37;
        flushSync();
        // The warning is on the tick and the line: the segment and its legend entry keep the group's color.
        expect(segments()[0].classList.contains("bg-neutral-400")).toBe(true);
        expect(bar.nextElementSibling!.firstElementChild!.firstElementChild!.classList.contains("bg-neutral-400")).toBe(
            true,
        );
        expect(tick.classList.contains("bg-danger-500")).toBe(true);
        expect(tick.classList.contains("bg-textcolor")).toBe(false);
        expect(fixed.classList.contains("text-danger-500")).toBe(true);
        expect(fixed.textContent?.replace(/\s+/g, " ").trim()).toBe(`${s.fixedShare(38)} ${s.fixedShareOver(37)}`);
        expect(tick.style.left).toBe("37%");
        for (const kind of ["main", "description"]) {
            const dot = opened.querySelector(
                `[data-context-meter-sections] [data-section="${kind}"]`,
            )!.firstElementChild!;
            expect(dot.classList.contains("bg-neutral-400"), `${kind} keeps the fixed group's neutral color`).toBe(
                true,
            );
        }

        // Empty groups contribute neither a segment nor a legend entry.
        patchMessage(ref, "m1", {
            generationInfo: {
                context: report({
                    sections: [sections[1], sections[3], { kind: "memory", tokens: 0 }, { kind: "history", tokens: 0 }],
                    input: 300,
                    adjustment: 0,
                }),
            },
        });
        flushSync();
        expect(segments().map((segment) => segment.style.width)).toEqual(["37.5%"]);
        expect(legend()).toEqual([`${s.groups.fixed} 300`]);
    });

    it("shows the lorebook and the character group in their own colors from 5% of the prompt budget", async () => {
        const s = language.contextUsage;
        // The prompt budget is 800, so a group is split out of the fixed one from 40 tokens.
        const sections = (lorebook: number, persona: number): ContextReport["sections"] => [
            { kind: "history", tokens: 400 },
            { kind: "main", tokens: 200 },
            { kind: "memory", tokens: 100 },
            { kind: "lorebook", tokens: lorebook },
            { kind: "description", tokens: 20 },
            { kind: "examples", tokens: 10 },
            { kind: "persona", tokens: persona },
        ];
        const show = (lorebook: number, persona: number, overrides: Partial<ContextReport> = {}) => {
            patchMessage(ref, "m1", {
                generationInfo: {
                    context: report({ sections: sections(lorebook, persona), input: 800, adjustment: 0, ...overrides }),
                },
            });
            flushSync();
        };
        install([reply("m1", { context: report({ sections: sections(40, 9), input: 800, adjustment: 0 }) })]);
        render();
        const opened = await openPanel();
        const bar = opened.querySelector("[data-context-meter-bar]")!;
        const segments = () => [...bar.querySelector<HTMLElement>(".h-3")!.children] as HTMLElement[];
        const colorOf = (element: Element) => [...element.classList].find((name) => /^bg-/.test(name));
        const legend = () =>
            [...bar.nextElementSibling!.children].map(
                (entry) => `${colorOf(entry.firstElementChild!)} ${entry.textContent?.replace(/\s+/g, " ").trim()}`,
            );
        const dots = () =>
            Object.fromEntries(
                [...opened.querySelectorAll<HTMLElement>("[data-context-meter-sections] li")].map((row) => [
                    row.dataset.section,
                    colorOf(row.firstElementChild!),
                ]),
            );

        // The lorebook is at 5% exactly; description, examples, and persona together are one token short of it.
        expect(segments().map((segment) => [colorOf(segment), parseFloat(segment.style.width)])).toEqual([
            ["bg-neutral-400", (239 / 800) * 100],
            ["bg-meter-lore", 5],
            ["bg-meter-memory", 12.5],
            ["bg-primary-500", 50],
        ]);
        expect(legend()).toEqual([
            `bg-neutral-400 ${s.groups.fixedRest} 239`,
            `bg-meter-lore ${s.groups.lore} 40`,
            `bg-meter-memory ${s.groups.memory} 100`,
            `bg-primary-500 ${s.groups.history} 400`,
        ]);
        expect(dots()).toEqual({
            history: "bg-primary-500",
            main: "bg-neutral-400",
            memory: "bg-meter-memory",
            lorebook: "bg-meter-lore",
            description: "bg-neutral-400",
            examples: "bg-neutral-400",
            persona: "bg-neutral-400",
        });
        // The fixed share still counts the split groups: (200 + 40 + 39) / 800.
        expect(opened.querySelector("[data-context-meter-fixed]")!.textContent?.trim()).toBe(s.fixedShare(35));

        // One more persona token brings the character group to 5%; one lorebook token fewer drops that group.
        show(39, 10);
        expect(legend()).toEqual([
            `bg-neutral-400 ${s.groups.fixedRest} 239`,
            `bg-meter-character ${s.groups.character} 40`,
            `bg-meter-memory ${s.groups.memory} 100`,
            `bg-primary-500 ${s.groups.history} 400`,
        ]);
        expect(dots()).toMatchObject({
            lorebook: "bg-neutral-400",
            description: "bg-meter-character",
            examples: "bg-meter-character",
            persona: "bg-meter-character",
        });

        // Both groups, in a fixed order whichever is larger, and over the warning without turning red.
        settings.ui.contextMeterFixedWarn = 10;
        show(40, 60);
        expect(legend()).toEqual([
            `bg-neutral-400 ${s.groups.fixedRest} 200`,
            `bg-meter-lore ${s.groups.lore} 40`,
            `bg-meter-character ${s.groups.character} 90`,
            `bg-meter-memory ${s.groups.memory} 100`,
            `bg-primary-500 ${s.groups.history} 400`,
        ]);
        expect(segments().map(colorOf)).toEqual([
            "bg-neutral-400",
            "bg-meter-lore",
            "bg-meter-character",
            "bg-meter-memory",
            "bg-primary-500",
        ]);

        // Neither group reaches 5%: one fixed block under its own name.
        show(39, 9);
        expect(legend()).toEqual([
            `bg-neutral-400 ${s.groups.fixed} 278`,
            `bg-meter-memory ${s.groups.memory} 100`,
            `bg-primary-500 ${s.groups.history} 400`,
        ]);
        expect(Object.values(dots()).filter((color) => color?.startsWith("bg-meter-"))).toEqual(["bg-meter-memory"]);

        // With no prompt budget there is nothing to take a share of.
        show(400, 60, { maxResponse: 1000 });
        expect(legend()[0]).toBe(`bg-neutral-400 ${s.groups.fixed} 690`);
    });

    it("explains the signed counting difference below the sections and omits it at zero", async () => {
        const s = language.contextUsage;
        install([reply("m1", { context: report() })]);
        render();
        const opened = await openPanel();
        for (const [adjustment, signed] of [
            [20, "+20"],
            [-70, "−70"],
        ] as const) {
            patchMessage(ref, "m1", { generationInfo: { context: report({ adjustment, input: 580 + adjustment }) } });
            flushSync();
            const line = opened.querySelector("[data-context-meter-other]")!;
            expect(line.textContent?.trim()).toBe(s.otherLine(signed));
            expect(line.getAttribute("title")).toBe(s.otherHelp);
            expect(line.classList.contains("text-textcolor2")).toBe(true);
            expect(opened.querySelector("[data-context-meter-sections]")!.nextElementSibling).toBe(line);
            expect(opened.querySelector('[data-context-meter-sections] [data-section="other"]')).toBeNull();
        }
        patchMessage(ref, "m1", { generationInfo: { context: report({ adjustment: 0, input: 580 }) } });
        flushSync();
        expect(opened.querySelector("[data-context-meter-other]")).toBeNull();
    });

    it("shows the lore tail in the dynamic section and retained tokens in the lore row, each only when positive", async () => {
        const s = language.contextUsage;
        const withCache = (cache: NonNullable<ContextReport["lore"]["cache"]>) =>
            report({ lore: { ...report().lore, active: 2, budget: 100, budgetUsed: 75, cache } });
        install([reply("m1", { context: withCache({ mode: "split", card: 45, retained: 0, tail: 62 }) })]);
        render();
        const opened = await openPanel();
        const line = (kind: "tail" | "retained") =>
            opened
                .querySelector(`[data-context-meter-${kind === "tail" ? "dynamic" : "lore"}]`)
                ?.querySelector(`[data-context-meter-lore-${kind}]`)
                ?.textContent?.replace(/\s+/g, " ")
                .trim();
        expect(line("tail")).toBe(`${s.sections.lorebook} ${s.tokens("62")}`);
        expect(opened.querySelectorAll("[data-context-meter-lore-tail]")).toHaveLength(1);
        expect(line("retained")).toBeUndefined();

        const showRetained = (tail: number) => {
            const context = withCache({ mode: "snapshot", card: 45, retained: 18, tail });
            patchMessage(ref, "m1", { generationInfo: { context } });
            flushSync();
        };
        showRetained(30);
        expect(line("tail")).toBe(`${s.sections.lorebook} ${s.tokens("30")}`);
        expect(line("retained")).toBe(`${s.loreRetained} ${s.tokens("18")}`);
        showRetained(0);
        expect(line("tail")).toBeUndefined();
        expect(line("retained")).toBe(`${s.loreRetained} ${s.tokens("18")}`);
    });

    it("keeps lore to its budget row until rejections need a danger bar and details", async () => {
        const s = language.contextUsage;
        const lore = { budgetUsed: 75, budget: 100, rejectedCount: 0, rejectedTokens: 0, active: 2 };
        install([reply("m1", { context: report({ lore }) })]);
        render();
        const opened = await openPanel();
        const block = opened.querySelector("[data-context-meter-lore]")!;
        expect(block.children).toHaveLength(1);
        expect(block.textContent?.replace(/\s+/g, " ").trim()).toBe(`${s.loreBudget} 75 / 100`);
        expect(block.querySelector('[aria-hidden="true"]')).toBeNull();
        expect(block.querySelector("[data-context-meter-lore-toggle]")).toBeNull();

        setChatMeta(ref, { loreBudgetWarnOff: true });
        flushSync();
        expect(block.querySelector('[aria-hidden="true"]')).toBeNull();
        expect(block.textContent).toContain(s.loreWarnOffNote);
        expect(block.querySelector("[data-context-meter-lore-toggle]")!.textContent?.trim()).toBe(s.loreWarnOn);

        patchMessage(ref, "m1", {
            generationInfo: {
                context: report({
                    lore: {
                        ...lore,
                        rejectedCount: 3,
                        rejectedTokens: 80,
                        rejected: [{ name: "Old war", tokens: 30 }],
                    },
                }),
            },
        });
        flushSync();
        const fill = block.querySelector<HTMLElement>('[aria-hidden="true"] > div')!;
        expect(fill.classList.contains("bg-danger-300")).toBe(true);
        expect(fill.style.width).toBe("75%");
        expect(block.textContent).toContain(s.loreRejected(3, "80"));
        expect(block.querySelector("[data-context-meter-lore-rejected]")).not.toBeNull();
        expect(block.textContent).toContain(s.loreRejectedMore(2));

        patchMessage(ref, "m1", { generationInfo: { context: report({ lore }) } });
        flushSync();
        expect(block.querySelector('[aria-hidden="true"], [data-context-meter-lore-rejected]')).toBeNull();
        expect(block.textContent).not.toContain(s.loreRejected(3, "80"));
    });

    it("opens the meter settings from the header button whose accessible label explains the basis", async () => {
        const s = language.contextUsage;
        install([reply("m1", { context: report() })]);
        render();
        const opened = await openPanel();
        const button = opened.querySelector<HTMLButtonElement>("[data-context-meter-settings]")!;
        expect(button.getAttribute("aria-label")).toBe(s.basis(s.basisTurns, 60));
        expect(button.getAttribute("title")).toBe(s.basis(s.basisTurns, 60));
        expect(button.nextElementSibling!.textContent?.trim()).toBe(s.close);
        expect(button.parentElement!.parentElement!.querySelector("h2")).not.toBeNull();
        expect(opened.textContent).not.toContain(s.basis(s.basisTurns, 60));

        settings.ui.contextMeterTurnUnit = "message";
        settings.ui.contextMeterFixedWarn = 45;
        flushSync();
        expect(button.getAttribute("aria-label")).toBe(s.basis(s.basisMessages, 45));
        expect(button.getAttribute("title")).toBe(s.basis(s.basisMessages, 45));
        button.click();
        flushSync();
        expect(panel()).toBeNull();
        expect(get(settingsOpen)).toBe(true);
        expect(get(SettingsMenuIndex)).toBe(INTERACTION_SETTINGS_MENU);
        expect(currentJump()).toMatchObject({
            kind: "section",
            id: "interaction.contextMeter",
            sectionId: "interaction.contextMeter",
            menu: INTERACTION_SETTINGS_MENU,
            available: true,
        });
    });

    it("opens focused and lists the sections largest first, with the counting difference outside the list", async () => {
        install([reply("m1", { context: report() })]);
        render();
        expect(panel()).toBeNull();
        const opened = await openPanel();
        expect(document.activeElement).toBe(opened);
        expect(chip()!.getAttribute("aria-expanded")).toBe("true");
        expect(chip()!.getAttribute("aria-controls")).toBe(opened.id);
        expect(opened.getAttribute("aria-labelledby")).toBe(`${opened.id}-title`);
        expect(sectionRows()).toEqual([
            ["history", `${language.contextUsage.sections.history} 450 tokens 56%`],
            ["main", `${language.contextUsage.sections.main} 100 tokens 13%`],
            ["description", `${language.contextUsage.sections.description} 30 tokens 4%`],
        ]);
        expect(opened.querySelector("[data-context-meter-other]")!.textContent?.trim()).toBe(
            language.contextUsage.otherLine("+20"),
        );
        // The bar has one segment per group with tokens: the fixed sections and the history, no memory.
        expect(opened.querySelector('[aria-hidden="true"].h-3')!.children.length).toBe(2);
        expect(opened.querySelector("[data-context-meter-reserve]")).toBeNull();
        expect(opened.textContent).not.toContain(language.contextUsage.approximate);
        expect(opened.querySelector("[data-context-meter-omitted]")).toBeNull();
        expect(opened.querySelector("[data-context-meter-lore]")).toBeNull();
    });

    it("shows a negative adjustment with its sign, the approximate note, and the omitted history", async () => {
        install([reply("m1", { context: trimmed({ adjustment: -15, attributionExact: false }) })]);
        render();
        const opened = await openPanel();
        expect(sectionRows().at(-1)).toEqual([
            "description",
            `${language.contextUsage.sections.description} 30 tokens 4%`,
        ]);
        expect(opened.querySelector("[data-context-meter-other]")!.textContent?.trim()).toBe(
            language.contextUsage.otherLine("−15"),
        );
        expect(opened.textContent).toContain(language.contextUsage.approximate);
        expect(opened.querySelector("[data-context-meter-omitted]")!.textContent).toBe(
            language.contextUsage.historyOmitted(2, "300"),
        );
        // Without memory the report gives no reason for what it left out, but none of it was summarized.
        const tags = opened.querySelectorAll<HTMLElement>("[data-context-meter-omitted-tags] span");
        expect([...tags].map((tag) => [tag.dataset.tone, tag.textContent])).toEqual([
            ["warn", language.contextUsage.omittedNoMemory],
        ]);
        // The setting's unit leads, the other in parentheses; the totals sit under them.
        expect(opened.querySelector("[data-context-meter-kept]")!.textContent).toBe(
            language.contextUsage.historySent(2, 4, "user"),
        );
        expect(opened.querySelector("[data-context-meter-total]")!.textContent).toBe(
            language.contextUsage.historyTotal(3, 6, "user"),
        );
    });

    it("reads a zero prompt budget as 100% and says so", async () => {
        install([reply("m1", { context: report({ maxContext: 1000, maxResponse: 1000, input: 600 }) })]);
        render();
        expect(chipText()).toBe("3 turns · 100% · fixed 100%");
        const opened = await openPanel();
        expect(opened.textContent).toContain(language.contextUsage.noBudget);
        // No percent column without a budget.
        expect(sectionRows()[0]).toEqual(["history", `${language.contextUsage.sections.history} 450 tokens`]);
    });

    it("shows the lorebook block for a rejection under a zero budget", async () => {
        install([
            reply("m1", {
                context: report({
                    lore: { budgetUsed: 0, budget: 0, rejectedCount: 2, rejectedTokens: 80, active: 0 },
                }),
            }),
        ]);
        render();
        const opened = await openPanel();
        const lore = opened.querySelector("[data-context-meter-lore]")!;
        expect(lore.textContent).toContain(language.contextUsage.loreRejected(2, "80"));
        expect(lore.textContent).toContain("0 / 0");
        // A report written before entries were named lists none.
        expect(lore.querySelector("[data-context-meter-lore-rejected]")).toBeNull();
    });

    it("warns on the chip of left-out lore, names the entries, and turns the warning off in this chat", async () => {
        install([
            reply("m1", {
                context: report({
                    lore: {
                        budgetUsed: 90,
                        budget: 100,
                        rejectedCount: 10,
                        rejectedTokens: 500,
                        rejected: [
                            { name: "Far kingdom", tokens: 60 },
                            { name: "Old war", tokens: 40 },
                        ],
                        active: 3,
                    },
                }),
            }),
        ]);
        render();
        const warned = () => chip()!.querySelector("[data-context-meter-lore-warn]") !== null;
        expect(warned()).toBe(true);
        expect(chip()!.getAttribute("aria-label")).toContain(language.contextUsage.loreWarnSummary(10));
        const opened = await openPanel();
        const lore = opened.querySelector("[data-context-meter-lore]")!;
        const named = () =>
            [...lore.querySelectorAll("[data-context-meter-lore-rejected] li")].map((row) =>
                row.textContent!.replace(/\s+/g, " ").trim(),
            );
        expect(named()).toEqual([
            "Far kingdom 60 tokens",
            "Old war 40 tokens",
            language.contextUsage.loreRejectedMore(8),
        ]);
        const toggle = () => lore.querySelector<HTMLButtonElement>("[data-context-meter-lore-toggle]")!;
        expect(toggle().textContent!.trim()).toBe(language.contextUsage.loreWarnOff);

        toggle().click();
        flushSync();
        expect(findChat(ref)!.loreBudgetWarnOff).toBe(true);
        expect(warned()).toBe(false);
        expect(chip()!.getAttribute("aria-label")).not.toContain(language.contextUsage.loreWarnSummary(10));
        // The popover still lists the entries and offers the warning back.
        expect(named()).toHaveLength(3);
        expect(lore.textContent).toContain(language.contextUsage.loreWarnOffNote);
        expect(toggle().textContent!.trim()).toBe(language.contextUsage.loreWarnOn);

        toggle().click();
        flushSync();
        expect(Object.hasOwn(findChat(ref)!, "loreBudgetWarnOff")).toBe(false);
        expect(warned()).toBe(true);
    });

    it("keeps the way back while the warning is off, even when the last request used no lore", async () => {
        install([reply("m1", { context: report() })]);
        render();
        const lore = async () => (await openPanel()).querySelector("[data-context-meter-lore]");
        expect(await lore()).toBeNull();
        chip()!.click();
        flushSync();

        setChatMeta(ref, { loreBudgetWarnOff: true });
        flushSync();
        const block = (await lore())!;
        expect(block.textContent).toContain(language.contextUsage.loreWarnOffNote);
        block.querySelector<HTMLButtonElement>("[data-context-meter-lore-toggle]")!.click();
        flushSync();
        expect(Object.hasOwn(findChat(ref)!, "loreBudgetWarnOff")).toBe(false);
    });

    it("sits above the chip when there is room, below it otherwise, and stays below alerts", async () => {
        install([reply("m1", { context: report() })]);
        render();
        const height = window.innerHeight;
        let opened = await openPanel({ top: 700, bottom: 744 });
        expect(opened.classList.contains("z-30")).toBe(true);
        expect(opened.style.bottom).toBe(`${height - 700 + 8}px`);
        expect(opened.style.top).toBe("auto");
        expect(opened.style.maxHeight).toBe(`${700 - 16}px`);
        keydown(opened, "Escape");

        opened = await openPanel({ top: 20, bottom: 64 });
        expect(opened.style.top).toBe(`${64 + 8}px`);
        expect(opened.style.bottom).toBe("auto");
        expect(opened.style.maxHeight).toBe(`${height - 64 - 16}px`);
    });

    it("keeps the box of unsaved editor drafts off the open panel", async () => {
        install([reply("m1", { context: report() })]);
        render();
        const opened = await openPanel();
        const box = await mountDraftBox({ ".context-meter-panel": [300, 760] });
        expect(box()).toBe(500);
        keydown(opened, "Escape");
        expect(box()).toBe(0);
    });

    it("closes when the chip scrolls out of view, not on a scroll while it is visible", async () => {
        install([reply("m1", { context: report() })]);
        render();
        const button = chip()!;
        await openPanel();
        document.dispatchEvent(new Event("scroll", { bubbles: true }));
        flushSync();
        expect(panel()).not.toBeNull();

        Object.defineProperty(button, "getBoundingClientRect", { value: () => ({ ...CHIP, top: -50, bottom: -6 }) });
        document.dispatchEvent(new Event("scroll", { bubbles: true }));
        flushSync();
        expect(panel()).toBeNull();
    });

    it("closes when its source disappears and does not reopen when the meter is turned back on", async () => {
        install([reply("m0"), reply("m1", { context: report() }), reply("m2", { context: trimmed() })]);
        render();
        let opened = await openPanel();
        expect(opened.querySelector("[data-context-meter-omitted]")).not.toBeNull();
        removeMessages(ref, ["m2"]);
        await settle();
        // The older report is the source now: the chip and the open popover follow it.
        expect(chipText()).toBe("3 turns · 75%");
        opened = panel()!;
        expect(opened).not.toBeNull();
        expect(opened.querySelector("[data-context-meter-omitted]")).toBeNull();
        removeMessages(ref, ["m1"]);
        await settle();
        expect(chip()).toBeNull();
        expect(panel()).toBeNull();

        patchMessage(ref, "m0", { generationInfo: { context: report() } });
        flushSync();
        await openPanel();
        settings.ui.contextMeter = false;
        flushSync();
        expect(chip()).toBeNull();
        expect(panel()).toBeNull();
        settings.ui.contextMeter = true;
        flushSync();
        expect(chip()).not.toBeNull();
        expect(panel()).toBeNull();
    });
});

describe("dismissal and focus", () => {
    beforeEach(() => {
        install([reply("m1", { context: report() })]);
        render();
    });

    it("closes on Escape with focus back on the chip, but not under an alert", async () => {
        const opened = await openPanel();
        vi.mocked(doingAlert).mockReturnValue(true);
        keydown(opened, "Escape");
        expect(panel()).not.toBeNull();

        vi.mocked(doingAlert).mockReturnValue(false);
        keydown(opened, "Escape");
        expect(panel()).toBeNull();
        expect(document.activeElement).toBe(chip());
        expect(chip()!.getAttribute("aria-expanded")).toBe("false");
    });

    it("closes on a pointer down outside, not on one inside or on the chip", async () => {
        const opened = await openPanel();
        pointerdown(opened.querySelector("h2")!);
        expect(panel()).not.toBeNull();
        pointerdown(chip()!);
        expect(panel()).not.toBeNull();
        pointerdown(outside());
        expect(panel()).toBeNull();
    });

    it("closes when focus leaves both the panel and the chip, also to a null destination once focus settles", async () => {
        let opened = await openPanel();
        focusout(opened, chip()!);
        expect(panel()).not.toBeNull();
        focusout(opened, opened.querySelector("button")!);
        expect(panel()).not.toBeNull();
        focusout(opened, outside());
        expect(panel()).toBeNull();

        // A null destination is decided once focus settles: still inside, it stays open; focus gone
        // from the document (browser chrome, another window), it closes.
        opened = await openPanel();
        focusout(opened, null);
        await settle();
        expect(panel()).not.toBeNull();
        const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
        focusout(opened, null);
        expect(panel()).not.toBeNull();
        await settle();
        expect(panel()).toBeNull();
        hasFocus.mockRestore();
    });

    it("the close button closes and returns focus to the chip", async () => {
        const opened = await openPanel();
        const close = [...opened.querySelectorAll("button")].find(
            (button) => button.textContent?.trim() === language.contextUsage.close,
        )!;
        close.click();
        flushSync();
        expect(panel()).toBeNull();
        expect(document.activeElement).toBe(chip());
    });
});

it("adds other versions, discarded replies and a continued typed message to the cost, each request once", () => {
    const paid = (totalUsd: number, cacheReadTokens: number) => ({
        cost: { totalUsd, inputUsd: totalUsd, cacheReadUsd: 0, outputUsd: 0, pricingSource: "catalog" as const },
        usage: {
            inputTokens: 100,
            uncachedInputTokens: 100 - cacheReadTokens,
            cacheReadTokens,
            outputTokens: 0,
            totalTokens: 100,
            source: "provider" as const,
            cacheReadReported: true,
        },
    });
    const version = (id: string, totalUsd: number, cacheReadTokens: number) => ({
        id,
        data: id,
        generationInfo: paid(totalUsd, cacheReadTokens),
    });
    const shown = {
        ...reply("r", { context: report(), ...paid(0.1, 0) } as never),
        // The slot of the shown version is refreshed only when another one is chosen.
        candidates: [version("other", 0.2, 50), version("shown", 5, 100)],
        selected: 1,
        discarded: paid(0.4, 100),
    };
    const typed = { chatId: "u", role: "user" as const, data: "typed", generationInfo: paid(0.05, 50) as never };
    install([shown, typed]);
    render();
    expect(target.querySelector("[data-context-meter-cost-chip]")?.textContent?.trim()).toBe(
        language.promptInspector.chipSummary.replace("{cost}", "$0.750").replace("{rate}", "50"),
    );
});

it("shows not loaded for a window with newer rows or without a held structured report, including legacy counts", async () => {
    for (const [start, length, info] of [
        [0, 1, { context: report() }],
        [1, 1, { inputTokens: 300, maxContext: 1000 }],
        [1, 1, undefined],
    ] as const) {
        forgetCharacter(ref.chaId, { discard: true });
        install([reply("older", info), reply("tail", info)]);
        const fixture = chatWindowFixture(ref);
        await fixture.page(start, length);
        render();
        expect(chipText()).toContain(language.contextUsage.notLoaded);
        expect(chipText()).not.toContain("%");
        const opened = await openPanel();
        expect(opened.textContent).toContain(language.contextUsage.reportNotLoaded);
        expect(opened.textContent).not.toContain(language.contextUsage.noReplyYet);
        expect(opened.textContent).not.toContain(language.contextUsage.legacyNote);
        expect(opened.querySelector("[data-context-meter-bar]")).toBeNull();
        await unmountMeters();
        fixture.read.mockRestore();
    }
});

it("keeps the newest structured report on a complete tail even when older rows are unloaded", async () => {
    forgetCharacter(ref.chaId, { discard: true });
    install([
        reply("old", { context: report() }),
        reply("report", { context: trimmed() }),
        reply("legacy", { inputTokens: 300, maxContext: 1000 }),
    ]);
    const fixture = chatWindowFixture(ref);
    await fixture.page(1, 2);
    render();
    expect(chipText()).toBe("2 turns · 75%");
    const opened = await openPanel();
    expect(opened.textContent).toContain(language.contextUsage.asOfLastReply);
    expect(opened.textContent).not.toContain(language.contextUsage.reportNotLoaded);
    fixture.read.mockRestore();
});
