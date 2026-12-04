import isEqual from "lodash/isEqual";
import type { RisuPlugin } from "../../../shared/plugins.ts";

let generation = 0;

/** Current revision of live plugin arguments read during transforms. */
export function pluginArgumentGeneration(): number {
    return generation;
}

/** Records a change to any plugin argument value read during transforms. */
export function notePluginArgumentsChanged(): void {
    generation++;
}

/** Whole-list replacements can also change the arguments read by a running hook. */
export function notePluginArgumentListChange(
    previous: readonly RisuPlugin[] | undefined,
    next: readonly RisuPlugin[] | undefined,
): void {
    const argumentsOf = (plugins: readonly RisuPlugin[] | undefined) =>
        Array.isArray(plugins) ? plugins.map((plugin) => [plugin?.name, plugin?.realArg]) : [];
    if (!isEqual(argumentsOf(previous), argumentsOf(next))) notePluginArgumentsChanged();
}
