import {
    MODEL_PRESET_FIELDS,
    MODEL_PROFILE_FIELDS,
    PROMPT_PRESET_FIELDS,
    PROMPT_PRESET_LOCAL_FIELDS,
    type PresetField,
} from "../../../../shared/presets.ts";

const modelFields = new Set<PresetField>(MODEL_PRESET_FIELDS);
const profileFields = new Set<PresetField>(MODEL_PROFILE_FIELDS);
const promptFields = new Set<PresetField>([...PROMPT_PRESET_FIELDS, ...PROMPT_PRESET_LOCAL_FIELDS]);

/** Looks up field ownership from the production partitions for schema assertions. */
export function presetFieldOwner(field: PresetField): "model" | "profile" | "prompt" | undefined {
    if (modelFields.has(field)) return "model";
    if (profileFields.has(field)) return "profile";
    if (promptFields.has(field)) return "prompt";
    return undefined;
}
