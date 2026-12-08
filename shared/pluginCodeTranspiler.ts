import type { transform } from "sucrase";

/** Use the same TypeScript transform for plugin startup and compatible exports. */
export function transpilePluginCode(code: string, transformCode: typeof transform): string {
    return transformCode(code, { transforms: ["typescript"] }).code;
}
