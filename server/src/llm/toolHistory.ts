/** Remembered tool arguments use the original provider's wire type. Only replay object inputs. */
export function toolInputObject(arg: unknown): Record<string, unknown> | undefined {
    if (typeof arg === "string") {
        if (arg === "") return {};
        try {
            arg = JSON.parse(arg);
        } catch {
            return undefined;
        }
    }
    return arg && typeof arg === "object" && !Array.isArray(arg) ? (arg as Record<string, unknown>) : undefined;
}

/** Keep the source JSON when possible so large numbers and formatting survive same-format replay. */
export function toolInputJson(arg: unknown): string | undefined {
    const input = toolInputObject(arg);
    if (!input) return undefined;
    return typeof arg === "string" && arg !== "" ? arg : JSON.stringify(input);
}
