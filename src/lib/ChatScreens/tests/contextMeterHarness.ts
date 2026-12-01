import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeEach, expect, vi } from "vitest";
import type { ContextReport } from "../../../../shared/contextReport.ts";
import { doingAlert } from "src/ts/alert";
import { memoryHealthFacts } from "src/ts/process/chatStatus.svelte";
import { resetMemoryTasks } from "src/ts/process/memoryTasks.svelte";
import { finishJump, jumpVersion } from "src/ts/setting/settingJump.svelte";
import type { ChatRef } from "src/ts/storage/chatStore.svelte";
import { settings } from "src/ts/storage/settingsViews.svelte";
import { installFlatDatabaseWithChats } from "src/ts/storage/tests/installFlatDatabase";
import { hypaV3ModalOpen, SettingsMenuIndex, settingsOpen } from "src/ts/stores.svelte";
import ContextMeter from "../ContextMeter.svelte";

export const ref: ChatRef = { chaId: "c", chatId: "k" };
const mounted: ReturnType<typeof mount>[] = [];
export let target: HTMLElement;

export type Info = { inputTokens?: number; maxContext?: number; context?: unknown };
export type FixtureMessage = { chatId: string; role: "user" | "char"; data: string; generationInfo?: Info };

/** A valid report: 800 tokens of prompt budget, 600 used, every eligible message kept. */
export function report(overrides: Partial<ContextReport> = {}): ContextReport {
    return {
        v: 1,
        maxContext: 1000,
        maxResponse: 200,
        input: 600,
        sections: [
            { kind: "main", tokens: 100 },
            { kind: "history", tokens: 450 },
            { kind: "description", tokens: 30 },
        ],
        adjustment: 20,
        attributionExact: true,
        history: { total: 6, kept: 6, totalUser: 3, keptUser: 3, droppedTokens: 0 },
        lore: { budgetUsed: 0, budget: 0, rejectedCount: 0, rejectedTokens: 0, active: 0 },
        tokenScope: "scope",
        historyDigest: "digest",
        ...overrides,
    };
}
/** A report whose history was trimmed: 4 of 6 messages and 2 of 3 user turns kept. */
export const trimmed = (overrides: Partial<ContextReport> = {}) =>
    report({ history: { total: 6, kept: 4, totalUser: 3, keptUser: 2, droppedTokens: 300 }, ...overrides });

export const reply = (chatId: string, info?: Info): FixtureMessage => ({
    chatId,
    role: "char",
    data: "reply",
    generationInfo: info,
});

export type ChatMemory = { memoryMode: "hypaV3" | "structuredMemory"; memoryEnabled: boolean };

/**
 * Installs the chat. Its memory is the one its newest report was sent with, on (HypaV3 or Structured
 * Memory, as the chat's own mode), unless `memory` says otherwise; a chat without one has no memory set up.
 */
export function install(messages: FixtureMessage[], memory?: ChatMemory | null) {
    const sent = (
        messages.findLast((message) => message.generationInfo?.context)?.generationInfo?.context as
            ContextReport | undefined
    )?.memory?.kind;
    const chatMemory =
        memory !== undefined
            ? memory
            : sent === "hypaV3" || sent === "structuredMemory"
              ? { memoryMode: sent, memoryEnabled: true }
              : null;
    installFlatDatabaseWithChats({
        characters: [
            {
                chaId: "c",
                type: "character",
                name: "C",
                chatPage: 0,
                chats: [{ id: "k", name: "K", note: "", localLore: [], message: messages, ...chatMemory }],
            },
        ],
    } as any);
    // The fixture installs no defaults: the settings are set as the server's normalization would.
    settings.memoryTranslateMedia.supaModelType = "none";
    settings.ui.contextMeter = true;
    settings.ui.contextMeterTurnUnit = "user";
    settings.ui.contextMeterFixedWarn = 60;
    settings.ui.contextMeterLookahead = true;
}

export const CHIP = { x: 500, y: 700, left: 500, right: 600, top: 700, bottom: 744, width: 100, height: 44 };

export type MeterOptions = { group?: boolean; draft?: string; generating?: boolean };

export function meterProps(options: MeterOptions = {}) {
    return {
        chatRef: ref,
        group: options.group ?? false,
        height: "44px",
        draft: options.draft ?? "",
        generating: options.generating ?? false,
    };
}

export function mountMeter(props: ReturnType<typeof meterProps>) {
    mounted.push(mount(ContextMeter, { target, props }));
    flushSync();
}

export function render(options?: MeterOptions) {
    mountMeter(meterProps(options));
}

export async function unmountMeters() {
    await Promise.all(mounted.splice(0).map((instance) => unmount(instance)));
}

export const chip = () => target.querySelector<HTMLButtonElement>("button.context-meter-chip");
export const panel = () => document.body.querySelector<HTMLElement>('[role="dialog"].context-meter-panel');
export const chipText = () => chip()?.textContent?.replace(/\s+/g, " ").trim();
export const memoryWord = () => chip()?.querySelector<HTMLElement>("[data-context-meter-memory-word]") ?? null;

/** Places the chip at `rect` (the stub the next `position()` reads) and opens the popover. */
export async function openPanel(rect: Partial<typeof CHIP> = {}) {
    const button = chip();
    expect(button).not.toBeNull();
    Object.defineProperty(button!, "getBoundingClientRect", {
        value: () => ({ ...CHIP, ...rect }),
        configurable: true,
    });
    button!.click();
    await settle();
    return panel()!;
}
export async function settle() {
    flushSync();
    await vi.advanceTimersByTimeAsync(0);
    flushSync();
}
export function keydown(element: Element, key: string) {
    element.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    flushSync();
}

export function setupContextMeter() {
    beforeEach(() => {
        vi.useFakeTimers();
        resetMemoryTasks();
        vi.mocked(doingAlert).mockReturnValue(false);
        vi.mocked(memoryHealthFacts).mockReset().mockReturnValue(null);
        settingsOpen.set(false);
        SettingsMenuIndex.set(-1);
        hypaV3ModalOpen.set(false);
        target = document.createElement("div");
        document.body.appendChild(target);
    });

    afterEach(async () => {
        await unmountMeters();
        finishJump(jumpVersion());
        document.body.replaceChildren();
        vi.useRealTimers();
    });
}
