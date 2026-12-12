import { afterEach, beforeAll, beforeEach, expect, vi } from "vitest";
import { bootMutations, mutationSync, warmMutationGraph } from "src/ts/storage/tests/mutationStoresHarness";
import type { StoreBackedServer } from "src/ts/storage/tests/storeBackedServer";
import type { MCPToolHandler } from "../../mcplib";

/** Per-file prompt answers and a real save adapter for character and module tools. */
export function createWriterHarness() {
    let server: StoreBackedServer | undefined;
    const confirm = vi.fn<typeof import("src/ts/alert").alertConfirm>();
    const held = new Set<(ok: boolean) => void>();

    function hold() {
        let release!: (ok: boolean) => void;
        confirm.mockReturnValueOnce(
            new Promise<boolean>((resolve) => {
                release = (ok) => {
                    held.delete(release);
                    resolve(ok);
                };
            }),
        );
        held.add(release);
        return release;
    }

    function setup(load: () => Promise<unknown>) {
        beforeAll(() => warmMutationGraph(load), 60_000);
        beforeEach(() => {
            localStorage.clear();
            sessionStorage.clear();
            vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
            vi.stubGlobal("location", { reload: vi.fn() });
            vi.spyOn(console, "warn").mockImplementation(() => {});
            vi.spyOn(console, "error").mockImplementation(() => {});
        });
        afterEach(() => {
            for (const release of held) release(false);
            mutationSync.stopAll();
            vi.clearAllTimers();
            vi.useRealTimers();
            vi.restoreAllMocks();
            vi.clearAllMocks();
            vi.unstubAllGlobals();
            server?.close();
            server = undefined;
        });
    }

    async function boot() {
        vi.resetModules();
        confirm.mockReset().mockResolvedValue(true);
        const booted = await bootMutations((fake) => {
            server = fake;
        });

        // Flush and compare after every refusal, even when a later operation could undo a stray write.
        const unchangedEach = async (acts: (() => Promise<string>)[]) => {
            const mirror = booted.mirrorText();
            const stored = booted.serverText();
            const batches = booted.fake.batchCount();
            const answers: string[] = [];
            for (const act of acts) {
                answers.push(await act());
                expect(booted.mirrorText()).toBe(mirror);
                await booted.sync.flushResources();
                expect(booted.serverText()).toBe(stored);
                expect(booted.fake.batchCount()).toBe(batches);
            }
            return answers;
        };
        const unchanged = async (act: () => Promise<string>) => (await unchangedEach([act]))[0];
        return { ...booted, hold, unchanged, unchangedEach };
    }

    return {
        setup,
        boot,
        confirm,
        serverAuth: async () =>
            (await import("src/ts/storage/tests/serverAuthMock")).createServerAuthMockForFetch((path, init) =>
                server!.fetch(path, init),
            ),
        alert: async () => (await import("src/ts/tests/alertMock")).createAlertMock({ alertConfirm: confirm }),
        modules: async () =>
            (await import("src/ts/tests/bootMocks")).createBootMock("modules", {
                getModuleLorebooks: () => [],
                getModuleAssets: () => [],
                getModuleMcps: () => [],
            }),
        parser: async () =>
            (await import("src/ts/tests/bootMocks")).createBootMock("parser", { hasher: async () => "" }),
    };
}

export const textTool = (handler: MCPToolHandler) => async (tool: string, args: Record<string, unknown>) =>
    ((await handler.handle(tool, args)) ?? []).map((content) => (content.type === "text" ? content.text : "")).join("");

export const lore = (comment: string, content: string, key = "") => ({
    key,
    content,
    comment,
    alwaysActive: false,
    secondkey: "",
    selective: false,
    insertorder: 100,
    mode: "normal",
});
export const regex = (comment: string) => ({
    comment,
    in: `${comment}In`,
    out: `${comment}Out`,
    type: "editdisplay",
    flag: "",
    ableFlag: true,
});
export const luaTrigger = (code: string) => ({
    comment: "first",
    type: "manual",
    conditions: [{ type: "var", var: "x", value: "1", operator: "=" }],
    effect: [
        { type: "triggerlua", code },
        { type: "setvar", var: "y", value: "2", operator: "=" },
    ],
});
