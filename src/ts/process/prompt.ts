import { convertSillyTavernPrompts } from "./sillyTavern";
import { settings } from "../storage/settingsViews.svelte";
import { tokenizeAccurate } from "../tokenizer";
import { presetTemplate } from "../storage/database.svelte";
import { newPresetId, normalizePreset } from "../../../shared/presets.ts";
import { addModelPreset, addModelProfile } from "../storage/collectionStore.svelte";
import { alertError, alertNormal } from "../alert";
import { language } from "src/lang";
import type { OobaChatCompletionRequestParams } from "../model/ooba";
import type { PromptItem } from "../../../shared/prompt.ts";

/**
 * Tab-side prompt-template token estimates and SillyTavern preset conversion. Token estimates
 * count only template-owned strings through `src/ts/tokenizer.ts`; they are not full send costs.
 * Conversion stores normalized prompt presets via `shared/presets.ts` and puts an instruct format
 * in a connection of its own, which a new unselected model preset uses. Chat-completion files cannot
 * be combined with instruct files; JSON parse failures during conversion propagate to the caller.
 */

/** Re-exports the shared prompt item types for tab callers. */
export type * from "../../../shared/prompt.ts";

/**
 * The tokens of a prompt template's own text, not what its slots fill in: the text of `plain` and
 * `jailbreak` items and the `innerFormat` of `persona`, `description`, `lorebook`, `postEverything`,
 * `authornote`, and `memory` items, each expanded as `tokenizeAccurate` does (`consti`: its
 * `consistantChar`). Chat, cache, and other items count nothing. Counted with the tab's main model.
 */
export async function tokenizePreset(prompts: PromptItem[], consti: boolean = false) {
    const strings: string[] = [];
    for (const prompt of prompts) {
        switch (prompt.type) {
            case "plain":
            case "jailbreak": {
                strings.push(prompt.text);
                break;
            }
            case "persona":
            case "description":
            case "lorebook":
            case "postEverything":
            case "authornote":
            case "memory": {
                if (prompt.innerFormat) {
                    strings.push(prompt.innerFormat);
                }
                break;
            }
        }
    }
    const counts = await Promise.all(strings.map((text) => tokenizeAccurate(text, consti)));
    return counts.reduce((sum, count) => sum + count, 0);
}

/** Recognizes supported SillyTavern JSON shapes; malformed or unknown input returns `NOTSUPPORTED`. */
export function detectPromptJSONType(text: string) {
    function notNull<T>(x: T | null): x is T {
        return x !== null && x !== undefined;
    }

    try {
        const parsed = JSON.parse(text);
        if (
            notNull(parsed.chat_completion_source) &&
            Array.isArray(parsed.prompts) &&
            Array.isArray(parsed.prompt_order)
        ) {
            return "STCHAT";
        } else if (notNull(parsed.temp) && notNull(parsed.rep_pen) && notNull(parsed.min_length)) {
            return "PARAMETERS";
        } else if (notNull(parsed.story_string) && notNull(parsed.chat_start)) {
            return "STCONTEXT";
        } else if (notNull(parsed.input_sequence) && notNull(parsed.output_sequence)) {
            return "STINST";
        }
    } catch (e) {}
    return "NOTSUPPORTED";
}

const typePriority = ["STINST", "PARAMETERS", "STCONTEXT", "STCHAT"];

type InstData = {
    system_prompt: string;
    input_sequence: string;
    output_sequence: string;
    last_output_sequence: string;
    system_sequence: string;
    stop_sequence: string;
    system_sequence_prefix: string;
    system_sequence_suffix: string;
    first_output_sequence: string;
    output_suffix: string;
    input_suffix: string;
    system_suffix: string;
    user_alignment_message: string;
    system_same_as_user: boolean;
    last_system_sequence: string;
    first_input_sequence: string;
    last_input_sequence: string;
    name: string;
};

/** The Playground converts an STCHAT file without a usable order to an empty template. */
export function stChatConvert(pre: unknown) {
    return convertSillyTavernPrompts(pre) ?? [];
}

/** Backend-specific sampler keys copied when enabled by an imported preset. */
export const OobaParams = [
    "tokenizer",
    "min_p",
    "top_k",
    "repetition_penalty",
    "repetition_penalty_range",
    "typical_p",
    "tfs",
    "top_a",
    "epsilon_cutoff",
    "eta_cutoff",
    "guidance_scale",
    "negative_prompt",
    "penalty_alpha",
    "mirostat_mode",
    "mirostat_tau",
    "mirostat_eta",
    "temperature_last",
    "do_sample",
    "seed",
    "encoder_repetition_penalty",
    "no_repeat_ngram_size",
    "min_length",
    "num_beams",
    "length_penalty",
    "early_stopping",
    "truncation_length",
    "max_tokens_second",
    "custom_token_bans",
    "auto_max_new_tokens",
    "ban_eos_token",
    "add_bos_token",
    "skip_special_tokens",
    "grammar_string",
];

/**
 * Converts SillyTavern preset files (as `detectPromptJSONType` typed them; `NOTSUPPORTED` ones are
 * skipped) into new presets, reporting by alert. An `STCHAT` chat-completion preset becomes one prompt
 * preset of its prompts (`stChatConvert`) with the common samplers read through `getParam` unset, and
 * may not be combined with an
 * `STINST` instruct file. Otherwise the `STINST`, `PARAMETERS`, and `STCONTEXT` files, applied in that
 * order, become a prompt preset with a fixed prompt template, a connection holding a Jinja instruct
 * template built from the instruct sequences and story string (a sequence that the file leaves out is
 * empty), and an unselected model preset that uses the connection. A common sampler read
 * through `getParam` that the `PARAMETERS` file does not enable is stored as -1000 (unset); the
 * backend-specific settings (`ooba`, `ainconfig`, ...) keep the template's defaults. Temperature and the
 * frequency and presence penalties are scaled by 100.
 */
export function promptConvertion(files: { name: string; content: string; type: string }[]) {
    let preset = safeStructuredClone(presetTemplate);
    let instData = {
        system_prompt: "",
        input_sequence: "",
        output_sequence: "",
        last_output_sequence: "",
        system_sequence: "",
        stop_sequence: "",
        system_sequence_prefix: "",
        system_sequence_suffix: "",
        first_output_sequence: "",
        output_suffix: "",
        input_suffix: "",
        system_suffix: "",
        user_alignment_message: "",
        system_same_as_user: false,
        last_system_sequence: "",
        first_input_sequence: "",
        last_input_sequence: "",
        name: "",
    };
    let story_string = "";
    let chat_start = "";
    preset.name = "";

    let type = "";

    files = files
        .filter((x) => x.type !== "NOTSUPPORTED")
        .sort((a, b) => {
            return typePriority.indexOf(a.type) - typePriority.indexOf(b.type);
        });

    if (files.findIndex((x) => x.type === "STINST") !== -1) {
        type = "STINST";
    }
    if (files.findIndex((x) => x.type === "STCHAT") !== -1) {
        if (type !== "") {
            alertError(`Both ${type} and STCHAT are not supported together.`);
            return;
        }
        type = "STCHAT";
    }

    let samplers: string[] = [];

    let oobaData: OobaChatCompletionRequestParams = {
        mode: "instruct",
    };

    for (let i = 0; i < files.length; i++) {
        const file = files[i];
        const data = JSON.parse(file.content);

        const getParam = (
            setname: keyof typeof preset,
            getname: string = "",
            arg: {
                multiplier?: number;
            } = {},
        ) => {
            if (getname === "") {
                getname = setname;
            }
            let multiplier = arg.multiplier ?? 1;
            if (samplers.includes(getname)) {
                //@ts-expect-error dynamic key access on preset with value from parsed JSON
                preset[setname] = data[getname] * multiplier;
            } else {
                //@ts-expect-error dynamic key assignment to preset, -1000 indicates unset sampler
                preset[setname] = -1000;
            }

            if (OobaParams.includes(getname)) {
                oobaData[getname] = data[getname];
            }
        };

        preset.name ||= instData.name ?? "";
        switch (file.type) {
            case "STINST": {
                instData = { ...instData, ...(data as Partial<InstData>) };
                if (data.system_same_as_user) {
                    instData.system_sequence = "";
                    instData.system_sequence_prefix = instData.input_sequence;
                    instData.system_sequence_suffix = instData.output_sequence;
                }
                break;
            }
            case "PARAMETERS": {
                samplers = Array.isArray(data.samplers) ? data.samplers : [];
                getParam("temperature", "temp", { multiplier: 100 });
                getParam("top_p");
                getParam("top_k");
                getParam("top_a");
                getParam("min_p");
                getParam("repetition_penalty", "rep_pen");
                getParam("frequencyPenalty", "freq_pen", { multiplier: 100 });
                getParam("PresensePenalty", "presence_penalty", { multiplier: 100 });
                for (const key of OobaParams) {
                    if (samplers.includes(key) && data[key] !== undefined && data[key] !== null) {
                        oobaData[key] = data[key];
                    }
                }
                break;
            }
            case "STCONTEXT": {
                story_string = data.story_string;
                chat_start = data.chat_start;
                break;
            }
            case "STCHAT": {
                samplers = [];
                getParam("temperature", "temperature", { multiplier: 100 });
                getParam("top_p");
                getParam("top_k");
                getParam("top_a");
                getParam("min_p");
                getParam("repetition_penalty", "repetition_penalty");
                getParam("frequencyPenalty", "frequency_penalty", { multiplier: 100 });
                getParam("PresensePenalty", "presence_penalty", { multiplier: 100 });
                const prompts = stChatConvert(data);
                preset.promptTemplate = prompts;
            }
        }
    }

    if (type === "STCHAT") {
        // A prompt preset only: the model is the model preset's choice.
        settings.presets.push(normalizePreset(preset, { id: newPresetId() }));

        alertNormal("Preset converted successfully. You can find it in bot setting presets");
        return;
    }

    preset.reverseProxyOobaArgs = oobaData;

    preset.promptTemplate = [
        {
            type: "plain",
            type2: "main",
            text: "",
            role: "system",
        },
        {
            type: "description",
        },
        {
            type: "persona",
        },
        {
            type: "lorebook",
        },
        {
            type: "chat",
            rangeStart: 0,
            rangeEnd: "end",
        },
        {
            type: "authornote",
        },
        {
            type: "plain",
            type2: "globalNote",
            text: "",
            role: "system",
        },
    ];

    //build a jinja template from the instData
    let jinja = "";

    jinja += story_string
        .replace(/{{user}}/gi, "{{risu_user}}")
        .replace(/{{user}}/gi, "{{risu_user}}")
        .replace(/{{system_prompt}}/gi, instData.system_prompt)
        .replace(/{{system}}/gi, instData.system_prompt)
        .replace(/{{#if (.+?){{\/if}}/gis, "")
        .replace(/{{(.+?)}}/gi, "")
        .replace(/\n\n+/g, "\n\n");
    jinja += chat_start;
    jinja += `{% for message in messages %}`;
    jinja += `{% if message.role == 'user' %}`;
    jinja += instData.input_sequence;
    jinja += `{{ message.content }}`;
    jinja += instData.input_suffix;
    jinja += `{% endif %}`;
    jinja += `{% if message.role == 'assistant' %}`;
    jinja += instData.output_sequence;
    jinja += `{{ message.content }}`;
    jinja += instData.output_suffix;
    jinja += `{% endif %}`;
    jinja += `{% if message.role == 'system' %}`;
    jinja += instData.system_sequence;
    jinja += instData.system_sequence_prefix;
    jinja += `{{ message.content }}`;
    jinja += instData.system_sequence_suffix;
    jinja += instData.system_suffix;
    jinja += `{% endif %}`;
    jinja += `{% endfor %}`;
    jinja += instData.output_sequence;

    preset.name ||= "Converted from JSON";

    settings.presets.push(normalizePreset(preset, { id: newPresetId() }));
    if (!files.some((file) => file.type === "STINST" || file.type === "STCONTEXT")) {
        // Samplers alone name no chat format: a template without sequences sends all messages without their roles.
        addModelPreset({ name: preset.name });
        alertNormal("Preset converted successfully. You can find it in bot setting presets");
        return;
    }
    // The instruct chat format belongs to a connection: it gets one of its own, in a model preset that
    // is not selected.
    const slot = {
        profileId: addModelProfile({
            name: preset.name,
            modelId: "openrouter",
            instructChatTemplate: "jinja",
            JinjaTemplate: jinja,
            useInstructPrompt: true,
        }),
    };
    addModelPreset({ name: preset.name, mainSlot: slot, subSlot: slot });

    alertNormal(language.promptConvertionDone(preset.name));
}
