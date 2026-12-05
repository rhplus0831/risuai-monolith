import { vi } from "vitest";
import type { RisuPlugin } from "../../../../shared/plugins.ts";

type Loader = Pick<typeof import("../plugins.svelte"), "loadPlugins" | "pluginsStarted">;

/** Device preference tests complete loading without starting plugin sandboxes. */
export function createPluginLoaderMock(overrides: Partial<Loader> = {}) {
    const defaults = {
        loadPlugins: vi.fn<Loader["loadPlugins"]>().mockResolvedValue(undefined),
        pluginsStarted: vi.fn<Loader["pluginsStarted"]>().mockResolvedValue(undefined),
    } satisfies Loader;
    return { ...defaults, ...overrides };
}

export function pluginFixture(name: string, overrides: Partial<RisuPlugin> = {}): RisuPlugin {
    return {
        name,
        enabled: true,
        version: "3.0",
        script: "",
        arguments: {},
        realArg: {},
        customLink: [],
        argMeta: {},
        ...overrides,
    };
}
