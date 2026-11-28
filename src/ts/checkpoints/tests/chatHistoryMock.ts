import { writable } from "svelte/store";
import { vi } from "vitest";

type ChatHistoryModule = typeof import("../chatHistory.svelte");

/**
 * Every export of `src/ts/checkpoints/chatHistory.svelte.ts` as a mock, for `vi.mock`. The stores are
 * plain writable stores holding null and false; the callable exports are `vi.fn()`s that answer
 * undefined. The defaults `satisfies` the module's type, so a new or reshaped export fails `pnpm check`
 * here.
 *
 * Load it inside the hoisted factory, and pass a file's own handles as `overrides`:
 *
 * ```ts
 * vi.mock("src/ts/checkpoints/chatHistory.svelte", async () =>
 *     (await import("src/ts/checkpoints/tests/chatHistoryMock")).createChatHistoryMock({ deleteChatHistory: mocks.remove }),
 * );
 * ```
 */
export function createChatHistoryMock(overrides: Partial<ChatHistoryModule> = {}): ChatHistoryModule {
    const defaults = {
        chatHistoryDialog: writable(null),
        chatHistoryBusy: writable(false),
        readChatHistoryStatus: vi.fn<ChatHistoryModule["readChatHistoryStatus"]>(),
        listChatHistoryLineages: vi.fn<ChatHistoryModule["listChatHistoryLineages"]>(),
        runChatHistoryPass: vi.fn<ChatHistoryModule["runChatHistoryPass"]>(),
        listChatHistoryCaptures: vi.fn<ChatHistoryModule["listChatHistoryCaptures"]>(),
        readChatHistoryCapture: vi.fn<ChatHistoryModule["readChatHistoryCapture"]>(),
        pinChatHistoryCapture: vi.fn<ChatHistoryModule["pinChatHistoryCapture"]>(),
        deleteChatHistory: vi.fn<ChatHistoryModule["deleteChatHistory"]>(),
        newChatFromCapture: vi.fn<ChatHistoryModule["newChatFromCapture"]>(),
        saveCaptureFile: vi.fn<ChatHistoryModule["saveCaptureFile"]>(),
        exportChatHistoryFile: vi.fn<ChatHistoryModule["exportChatHistoryFile"]>(),
        pickChatHistoryFile: vi.fn<ChatHistoryModule["pickChatHistoryFile"]>(),
        importChatHistoryFile: vi.fn<ChatHistoryModule["importChatHistoryFile"]>(),
        runChatHistoryAction: vi.fn<ChatHistoryModule["runChatHistoryAction"]>(),
        chatHistoryFailureText: vi.fn<ChatHistoryModule["chatHistoryFailureText"]>(),
    } satisfies ChatHistoryModule;
    return { ...defaults, ...overrides };
}
