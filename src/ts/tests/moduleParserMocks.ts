import { vi } from "vitest";

type Modules = typeof import("../process/modules");
type Parser = typeof import("../parser/parser.svelte");

/** Empty module readers for fixtures that do not exercise module resolution. */
export function createModulesMock() {
    return {
        moduleUpdate: vi.fn<Modules["moduleUpdate"]>(),
        getModules: vi.fn<Modules["getModules"]>(() => []),
        getModuleLorebooks: vi.fn<Modules["getModuleLorebooks"]>(() => []),
        getModuleAssets: vi.fn<Modules["getModuleAssets"]>(() => []),
    } satisfies Pick<Modules, "moduleUpdate" | "getModules" | "getModuleLorebooks" | "getModuleAssets">;
}

/** Leave chat text untouched when CBS expansion is outside the scenario. */
export function createParserMock() {
    return {
        risuChatParser: vi.fn<Parser["risuChatParser"]>((text) => text),
    } satisfies Pick<Parser, "risuChatParser">;
}
