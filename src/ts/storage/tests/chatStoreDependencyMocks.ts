import { vi } from "vitest";
import type { ServerHolder } from "./chatStoreHarness";
import { createServerAuthMock } from "./serverAuthMock";

type Modules = typeof import("../../process/modules");
type Parser = typeof import("../../parser/parser.svelte");

/** Resolve the server and its fetch method on each call so a new boot or a test's spy takes effect. */
export function createChatStoreAuthMock(server: ServerHolder) {
    return createServerAuthMock({
        authFetch: (path, init) => server.current!.fetch(path, init),
    });
}

export function createModulesMock() {
    return {
        moduleUpdate: vi.fn(),
        getModules: vi.fn(() => []),
        getModuleLorebooks: vi.fn(() => []),
        getModuleAssets: vi.fn(() => []),
    } satisfies Pick<Modules, "moduleUpdate" | "getModules" | "getModuleLorebooks" | "getModuleAssets">;
}

export function createParserMock() {
    return {
        risuChatParser: vi.fn((text: string) => text),
    } satisfies Pick<Parser, "risuChatParser">;
}
