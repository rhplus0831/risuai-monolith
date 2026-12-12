import { convertSillyTavernPrompts } from "../process/sillyTavern";
import { language } from "../../lang";
import { encode as encodeMsgpack, decode as decodeMsgpack } from "msgpackr/index-no-eval";
import * as fflate from "fflate";
import { decodeRPack, encodeRPack } from "../rpack/rpack_js";
import { decryptBuffer, encryptBuffer, selectSingleFileHandle } from "../util";
import { downloadFile } from "../globalApi.svelte";
import { alertError, alertNormal } from "../alert";
import { prebuiltPresets } from "../process/templates/templates";
import {
    newPresetId,
    normalizeModelPreset,
    normalizePreset,
    normalizePromptTemplate,
    plainClone,
    PRESET_DEFAULTS,
    PRESET_RECORD_FIELDS,
    presetTemplate,
    PROMPT_PRESET_FIELDS,
} from "../../../shared/presets.ts";
import type { botPreset } from "../../../shared/database.ts";
import { safeStructuredClone } from "../polyfill";
import { addPreset, dropItemFromFolders } from "./collectionStore.svelte";
import { inflatePreset, MAX_PRESET_BYTES, MAX_PRESET_FILE_BYTES } from "./presetImport";
import { selectModelPreset, selectPreset, selection } from "./selection.svelte";
import { editedMainProfile, editedPresetRecord, settings } from "./settingsViews.svelte";
import { maxContextOverrideOf } from "../../../shared/sections.ts";

/**
 * The preset actions of the preset lists: copy, switch, apply a template, export, and import, over
 * the `presets` record (prompt presets) and the `modelPresets` collection
 * (`settingsViews.svelte.ts`). Every preset field lives in its own preset (the views write them
 * there directly), so a switch only changes this tab's selection.
 */

/** Adds a copy of prompt preset `id` under a new id; the copy starts active (never archived). */
export function copyPreset(id: string) {
    const presets = settings.presets;
    const source = presets.find((preset) => preset.id === id);
    if (!source) {
        return;
    }
    const copy = plainClone(source);
    delete copy.archived;
    presets.push(normalizePreset({ ...copy, name: `${copy.name} Copy` }, { id: newPresetId() }));
}

/** Selects prompt preset `id` for this client (nothing else changes: the model preset is its own). */
export function changeToPreset(id: string) {
    if (settings.presets.some((preset) => preset.id === id)) {
        selectPreset(id);
    }
}

/** Selects model preset `id` for this client. */
export function changeToModelPreset(id: string) {
    if (settings.modelPresets?.some((preset) => preset.id === id)) {
        selectModelPreset(id);
    }
}

/** Copies model preset `id` under a new id, keeping its profile references. Returns the new id. */
export function copyModelPreset(id: string): string | undefined {
    const presets = settings.modelPresets;
    const source = presets?.find((preset) => preset.id === id);
    if (!presets || !source) {
        return undefined;
    }
    const copy = plainClone(source);
    const copyId = newPresetId();
    presets.push(normalizeModelPreset({ ...copy, name: `${copy.name} Copy` }, { id: copyId }));
    return copyId;
}

/**
 * Removes model preset `id`. The last model preset is never removed (a
 * selection always needs a record; returns `false`). Removing the selected one selects the first
 * remaining one, as deleting the selected prompt preset does.
 */
export function removeModelPreset(id: string): boolean {
    const presets = settings.modelPresets;
    const index = presets?.findIndex((preset) => preset.id === id) ?? -1;
    if (!presets || index === -1 || presets.length <= 1) {
        return false;
    }
    presets.splice(index, 1);
    dropItemFromFolders("modelPresetFolders", id);
    const next = presets[0];
    if (next && !presets.some((preset) => preset.id === selection.modelPresetId)) {
        selectModelPreset(next.id);
    }
    return true;
}

/**
 * Replaces the selected prompt preset's settings with `template` (a prebuilt preset), keeping its
 * id, name, image, and `archived`. The template's model fields are not applied (`normalizePreset` drops them).
 */
export function applyPresetTemplate(template: Omit<botPreset, "id">) {
    const current = editedPresetRecord();
    if (!current) {
        return;
    }
    const presets = settings.presets;
    const index = presets.findIndex((preset) => preset.id === current.id);
    presets[index] = normalizePreset(
        { ...plainClone(template), name: current.name, image: current.image, archived: current.archived },
        { id: current.id },
    );
}

/** A context size that takes effect: a finite number above 0. */
function isPositiveSize(value: unknown): value is number {
    return typeof value === "number" && Number.isFinite(value) && value > 0;
}

/** Keep the export readable by the importer, even for a preset added from an uncompressed JSON file. */
async function encodePresetFile(preset: Record<string, unknown>): Promise<Uint8Array | null> {
    const payload = encodeMsgpack(preset);
    if (payload.byteLength > MAX_PRESET_BYTES) return null;
    const container = encodeMsgpack({
        presetVersion: 2,
        type: "preset",
        preset: await encryptBuffer(payload, "risupreset"),
    });
    if (container.byteLength > MAX_PRESET_BYTES) return null;
    const compressed = fflate.compressSync(container);
    // RPack maps each byte to exactly one output byte.
    if (compressed.byteLength > MAX_PRESET_FILE_BYTES) return null;
    return encodeRPack(compressed);
}

/**
 * Exports prompt preset `id` as a `.json` or `.risup` file (`return`: the data and the `.risup`
 * bytes, nothing downloaded): `name`, `image`, and every `PROMPT_PRESET_FIELDS` field; no id,
 * `archived`, or credential. Its one model field is upstream RisuAI's `maxContext`: the preset's
 * context size override (`maxContextOverrideOf`), else the main profile the views resolve now
 * (`editedMainProfile`) when its `maxContext` is above 0, else the `PRESET_DEFAULTS` value.
 */
export async function downloadPreset(id: string, type: "json" | "risupreset" | "return" = "json") {
    const source = settings.presets.find((preset) => preset.id === id);
    if (!source) {
        return;
    }
    const stored = plainClone(source) as unknown as Record<string, unknown>;
    // A prompt preset file: `name`, `image`, and every prompt field, an unset one as an explicit
    // `undefined`, as the export did before the settings were split into section records (the JSON
    // copy drops them): an importer spreads `presetTemplate` under the file, so an absent key would take the
    // template's value instead (`promptPreprocess: false`). No id, no credential, and one model
    // field: `maxContext`, which upstream RisuAI applies on a preset switch, as the main model's
    // effective size (the override, else the main profile's; never 0, which caps every prompt).
    const pres: Record<string, unknown> = {};
    for (const field of [...PRESET_RECORD_FIELDS, ...PROMPT_PRESET_FIELDS]) {
        pres[field] = stored[field];
    }
    const profileContext = editedMainProfile.maxContext;
    pres.maxContext =
        maxContextOverrideOf(stored) ?? (isPositiveSize(profileContext) ? profileContext : PRESET_DEFAULTS.maxContext);
    const fileName = typeof pres.name === "string" ? pres.name : "";

    if (type === "json") {
        downloadFile(fileName + "_preset.json", Buffer.from(JSON.stringify(pres, null, 2)));
    } else if (type === "risupreset" || type === "return") {
        const buf = await encodePresetFile(pres);
        if (!buf) {
            alertError(language.errors.presetExportTooLarge);
            return;
        }
        if (type === "risupreset") {
            downloadFile(fileName + "_preset.risup", buf);
        } else {
            return {
                data: pres,
                buf,
            };
        }
    }

    alertNormal(language.successExport);

    return {
        data: pres,
        buf: null,
    };
}

/**
 * Imports a prompt preset file (`f`, else one the user picks) as a new prompt preset through
 * `addPreset`, so it gets a fresh id on every path, even when the file carries one, and starts active
 * (`archived` dropped). A NovelAI preset (`presetVersion` 3 or later) and a SillyTavern preset are
 * converted. The file's model fields and a `proxyKey` are ignored (`normalizePreset` drops them),
 * except that a RisuAI file's `maxContext` seeds an unset `maxContextOverrideSize`; the override
 * stays off unless the file turns `maxContextOverride` on. Returns the new preset's id, or undefined
 * when the picker is cancelled or a `.risup`/`.risupreset` is refused (alerted, with nothing imported).
 */
export async function importPreset(
    f: {
        name: string;
        data: Uint8Array | Blob;
    } | null = null,
) {
    if (!f) {
        const file = await selectSingleFileHandle(["json", "preset", "risupreset", "risup"]);
        if (!file) return;
        f = { name: file.name, data: file };
    }
    let pre: any;
    const name = f.name.toLowerCase();
    const compressed = name.endsWith(".risupreset") || name.endsWith(".risup");
    if (compressed && ("size" in f.data ? f.data.size : f.data.byteLength) > MAX_PRESET_FILE_BYTES) {
        alertError(language.errors.presetTooLarge);
        return;
    }
    const data = "arrayBuffer" in f.data ? new Uint8Array(await f.data.arrayBuffer()) : f.data;
    if (compressed) {
        try {
            const bytes = inflatePreset(name.endsWith(".risup") ? await decodeRPack(data) : data);
            if (!bytes) {
                alertError(language.errors.presetTooLarge);
                return;
            }
            const decoded = decodeMsgpack(bytes);
            if ((decoded?.presetVersion !== 0 && decoded?.presetVersion !== 2) || decoded.type !== "preset") {
                alertError(language.errors.unsupportedPreset);
                return;
            }
            pre = {
                ...presetTemplate,
                ...decodeMsgpack(Buffer.from(await decryptBuffer(decoded.preset ?? decoded.pres, "risupreset"))),
            };
        } catch {
            alertError(language.errors.noData);
            return;
        }
    } else {
        pre = { ...presetTemplate, ...JSON.parse(Buffer.from(data).toString("utf-8")) };
    }
    if (pre?.promptTemplate !== undefined) {
        pre.promptTemplate = normalizePromptTemplate(pre.promptTemplate);
    }
    if (pre.presetVersion && pre.presetVersion >= 3) {
        //NAI preset
        const pr = safeStructuredClone(prebuiltPresets.NAI);
        pr.temperature = pre.parameters.temperature * 100;
        pr.maxResponse = pre.parameters.max_length;
        pr.NAISettings.topK = pre.parameters.top_k;
        pr.NAISettings.topP = pre.parameters.top_p;
        pr.NAISettings.topA = pre.parameters.top_a;
        pr.NAISettings.typicalp = pre.parameters.typical_p;
        pr.NAISettings.tailFreeSampling = pre.parameters.tail_free_sampling;
        pr.NAISettings.repetitionPenalty = pre.parameters.repetition_penalty;
        pr.NAISettings.repetitionPenaltyRange = pre.parameters.repetition_penalty_range;
        pr.NAISettings.repetitionPenaltySlope = pre.parameters.repetition_penalty_slope;
        pr.NAISettings.frequencyPenalty = pre.parameters.repetition_penalty_frequency;
        pr.NAISettings.presencePenalty = pre.parameters.repetition_penalty_presence;
        pr.PresensePenalty = pre.parameters.repetition_penalty_presence * 100;
        pr.NAISettings.cfg_scale = pre.parameters.cfg_scale;
        pr.NAISettings.mirostat_lr = pre.parameters.mirostat_lr;
        pr.NAISettings.mirostat_tau = pre.parameters.mirostat_tau;
        pr.name = pre.name ?? "Imported";
        return addPreset(normalizePreset(pr));
    }

    const stPrompts = convertSillyTavernPrompts(pre);
    if (stPrompts) {
        const pr = safeStructuredClone(presetTemplate);
        pr.promptTemplate = stPrompts;
        pr.temperature = (pre.temperature ?? 0.8) * 100;
        pr.frequencyPenalty = (pre.frequency_penalty ?? 0.7) * 100;
        pr.PresensePenalty = pre.presence_penalty * 0.7 * 100;
        pr.top_p = pre.top_p ?? 1;

        pr.name = "Imported ST Preset";
        return addPreset(normalizePreset(pr));
    }
    pre.name ??= "Imported";
    // The context size override keeps the file's own size, else takes the compatibility `maxContext`
    // (every upstream RisuAI preset has one; the template gives 4000 when a file lacks it). Only a
    // file's own `maxContextOverride` turns it on.
    if (!isPositiveSize(pre.maxContextOverrideSize) && isPositiveSize(pre.maxContext)) {
        pre.maxContextOverrideSize = pre.maxContext;
    }
    // An imported preset always gets a fresh id, even when the file carries one (`addPreset`). It
    // is a prompt preset: the model fields and a `proxyKey` the file carries are ignored.
    // Normalized first, as before: a converted value the file lacks (a `NaN` from arithmetic on a
    // missing parameter) becomes the field's default instead of refusing the import. A file's
    // `archived` (another fork exports it) is list metadata of the exporting install: an imported
    // preset starts active.
    delete pre.archived;
    return addPreset(normalizePreset(pre));
}
