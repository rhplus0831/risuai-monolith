import type { TranslatorPreset } from "../../../../shared/settings.ts";

/** Compare imported settings without their freshly assigned preset and step ids. Keep profile references. */
export function withoutIds({ id: _presetId, steps, ...preset }: TranslatorPreset) {
    return { ...preset, steps: steps.map(({ id: _stepId, ...step }) => step) };
}
