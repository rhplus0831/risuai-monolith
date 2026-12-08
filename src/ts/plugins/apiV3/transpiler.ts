import { transpilePluginCode } from "../../../../shared/pluginCodeTranspiler.ts";

export async function pluginCodeTranspiler(code: string): Promise<string> {
    const { transform } = await import("sucrase");
    return transpilePluginCode(code, transform);
}
