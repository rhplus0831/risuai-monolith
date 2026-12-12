import { vi } from "vitest";

/** Fresh handles for one panel suite's hoisted module mocks. */
export function createPanelIo() {
    return {
        selectSingleFileHandle: vi.fn<typeof import("src/ts/util").selectSingleFileHandle>(),
        runServerJob: vi.fn<typeof import("src/ts/process/serverCommands").runServerJob>(),
        authFetch: vi.fn<typeof import("src/ts/storage/serverAuth").authFetch>(),
        downloadFile: vi.fn<typeof import("src/ts/globalApi.svelte").downloadFile>(),
    };
}

export type PanelIo = ReturnType<typeof createPanelIo>;
