// @vitest-environment happy-dom

import { flushSync, mount, tick, unmount } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sync = vi.hoisted(() => ({ revision: "secrets-1" }));
vi.mock("src/ts/storage/resourceSync.svelte", async () => {
    const { fromStore, writable } = await import("svelte/store");
    const state = writable(false);
    const reactive = fromStore(state);
    return (await import("src/ts/tests/bootMocks")).createBootMock("resourceSync", {
        saving: {
            get state() {
                return reactive.current;
            },
            set state(value) {
                state.set(value);
            },
        },
        heldRecordRevision: (kind, id) => (kind === "secrets" && id === "main" ? sync.revision : null),
    });
});
vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());

import { changeLanguage, language } from "src/lang";
import { changeSelect } from "src/lib/UI/tests/changeSelect";
import { alertError } from "src/ts/alert";
import * as globalApi from "src/ts/globalApi.svelte";
import * as auxFetch from "src/ts/network/auxFetch";
import * as util from "src/ts/util";
import { applyRaw, recordData, setRecordWriteListener } from "src/ts/storage/records.svelte";
import { llmSecretState, setMaskedSecrets } from "src/ts/storage/llmSecrets.svelte";
import { maskSecrets } from "../../../../shared/llmSecrets.ts";
import { saving } from "src/ts/storage/resourceSync.svelte";
import { settings } from "src/ts/storage/settingsViews.svelte";
import { installFlatDatabase } from "src/ts/storage/tests/installFlatDatabase";
import ImageGenerationSettings from "./ImageGenerationSettings.svelte";

type Lora = { path: string; scale: number };
const initial: Lora[] = [{ path: "owner/initial", scale: 1 }];
const remoteA: Lora[] = [{ path: "owner/remote-a", scale: 0.5 }];
const remoteB: Lora[] = [{ path: "owner/remote-b", scale: 1.5 }];
const mounted: ReturnType<typeof mount>[] = [];
/** Runs every promise continuation that is ready; nothing here waits on a timer. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const writes = vi.fn<(loras: Lora[] | undefined) => void>();
const saved = () => {
    const loras = settings.secrets.wavespeedImage.loras;
    return loras === undefined ? undefined : (JSON.parse(JSON.stringify(loras)) as Lora[]);
};
const wavespeedKey = "wavespeed-fixture-key";
/** The `secrets` mirror's WaveSpeed settings: the stored key is only in the mask (`beforeEach`). */
const wavespeed = (loras: Lora[]) => ({
    key: "",
    model: "with-loras",
    reference_mode: "",
    loras: structuredClone(loras),
});

function receive(loras: Lora[], revision: string) {
    sync.revision = revision;
    // Live updates replace the whole secrets record, never assign through the settings view.
    applyRaw("secrets", { wavespeedImage: wavespeed(loras) });
    flushSync();
}

function mountPage() {
    const target = document.createElement("div");
    document.body.append(target);
    mounted.push(mount(ImageGenerationSettings, { target }));
    flushSync();
    return target;
}

async function render() {
    const target = mountPage();
    const button = (name: string) =>
        [...target.querySelectorAll("button")].find((candidate) => candidate.textContent?.trim() === name)!;
    button("Refresh Models").click();
    flushSync();
    // The model list arrives after a few promise hops; its loading label ends with it. No timers are involved.
    for (let turn = 0; turn < 10 && !button("Refresh Models"); turn++) await tick();
    flushSync();
    expect(button("Refresh Models"), "the model list finished loading").toBeDefined();
    // The stored key makes the model list an auxiliary operation; the tab sends no key with it.
    expect(auxFetch.auxFetchJson).toHaveBeenLastCalledWith(
        "wavespeed-models",
        "https://api.wavespeed.ai/api/v3/models",
        {
            method: "GET",
        },
    );
    expect(JSON.stringify(vi.mocked(auxFetch.auxFetchJson).mock.lastCall)).not.toContain(wavespeedKey);
    expect(globalApi.globalFetch).not.toHaveBeenCalled();
    const inputs = () => [...target.querySelectorAll<HTMLInputElement>('input[placeholder^="LoRA "]')];
    const sliders = () => [...target.querySelectorAll<HTMLElement>('[role="slider"]')];
    return {
        target,
        button,
        rows: () =>
            inputs()
                .map((input, index) => ({
                    path: input.value,
                    scale: Number(sliders()[index].getAttribute("aria-valuenow")),
                }))
                .filter((row) => row.path !== ""),
        editPath(path: string) {
            inputs()[0].value = path;
            inputs()[0].dispatchEvent(new Event("input", { bubbles: true }));
            flushSync();
        },
        increaseScale() {
            sliders()[0].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
            flushSync();
        },
        selectModel(model: string) {
            const select = [...target.querySelectorAll("select")].find((select) =>
                [...select.options].some((option) => option.value === "with-loras"),
            )!;
            changeSelect(select, model);
            flushSync();
        },
    };
}

beforeEach(() => {
    saving.state = false;
    sync.revision = "secrets-1";
    installFlatDatabase({ characters: [], sdProvider: "wavespeed", wavespeedImage: wavespeed(initial) });
    llmSecretState.queue.length = 0;
    setMaskedSecrets(maskSecrets({ wavespeedImage: { key: wavespeedKey } }, "secrets"), [], "secrets");
    writes.mockClear();
    setRecordWriteListener((kind) => {
        if (kind === "secrets") writes(saved());
    });
    vi.spyOn(globalApi, "globalFetch").mockRejectedValue(new Error("Unexpected globalFetch"));
    vi.spyOn(auxFetch, "auxFetchJson").mockResolvedValue({
        ok: true,
        status: 200,
        data: {
            code: 200,
            data: [
                {
                    model_id: "with-loras",
                    name: "LoRA model",
                    type: "text-to-image",
                    base_price: 1,
                    api_schema: { api_schemas: [{ request_schema: { properties: { loras: {} } } }] },
                },
                { model_id: "without-loras", name: "Plain model", type: "text-to-image", base_price: 1 },
                { model_id: "reference", name: "Reference model", type: "image-to-image", base_price: 1 },
                {
                    model_id: "another-reference",
                    name: "Another reference model",
                    type: "image-to-image",
                    base_price: 1,
                },
            ],
        },
    });
});

afterEach(async () => {
    for (const instance of mounted.splice(0)) await unmount(instance);
    setRecordWriteListener(null);
    document.body.replaceChildren();
    vi.restoreAllMocks();
    vi.useRealTimers();
});

describe("NovelAI image models", () => {
    const legacyModel = "nai-diffusion-2";

    beforeEach(() => {
        installFlatDatabase({
            characters: [],
            sdProvider: "novelai",
            NAIImgModel: legacyModel,
            NAIImgConfig: { sampler: "k_euler_ancestral", noise_schedule: "karras", reference_mode: "" },
        });
    });

    it("offers the V5 Full Medium model and omits the V2 model", () => {
        const target = mountPage();
        const modelSelect = [...target.querySelectorAll("select")].find((select) =>
            [...select.options].some((option) => option.value.startsWith("nai-diffusion-")),
        );
        expect(modelSelect, "NovelAI model select").toBeDefined();
        const options = [...modelSelect!.options].map((option) => option.value);
        expect.soft(options).toContain("nai-diffusion-5-full-medium");
        expect(options).not.toContain(legacyModel);
    });

    it("keeps a stored V2 model when the page opens", async () => {
        const recordWrites = vi.fn();
        setRecordWriteListener(recordWrites);

        mountPage();
        await tick();

        expect(settings.memoryTranslateMedia.NAIImgModel).toBe(legacyModel);
        expect(recordData("memoryTranslateMedia")).toHaveProperty("NAIImgModel", legacyModel);
        expect(recordWrites).not.toHaveBeenCalledWith("memoryTranslateMedia");
    });
});

describe("ComfyUI", () => {
    const originalWorkflow = '{\n  "1": { "class_type": "SaveImage" }\n}';

    beforeEach(async () => {
        await changeLanguage("ko");
        vi.mocked(alertError).mockClear();
        installFlatDatabase({
            characters: [],
            sdProvider: "comfyui",
            comfyConfig: { workflow: originalWorkflow, timeout: 30 },
        });
    });

    afterEach(async () => {
        await changeLanguage("en");
    });

    async function uploadWorkflow(text: string | null) {
        const target = mountPage();
        const workflow = target.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${language.comfyWorkflow}"]`);
        const upload = [...target.querySelectorAll("button")].find((button) => {
            const name = button.getAttribute("aria-label") || button.textContent?.trim() || button.title;
            return name === language.comfyWorkflowUpload;
        });
        expect(workflow?.value, "textarea with the translated workflow label").toBe(originalWorkflow);
        expect(upload, "button with the workflow upload name").toBeDefined();
        expect(workflow!.compareDocumentPosition(upload!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

        const picker = vi
            .spyOn(util, "selectSingleFile")
            .mockResolvedValueOnce(
                text === null ? null : { name: "workflow.json", data: new TextEncoder().encode(text) },
            );
        upload!.click();
        await tick();
        flushSync();

        expect(picker).toHaveBeenCalledExactlyOnceWith(["json"]);
        return workflow!;
    }

    it("says how to start a ComfyUI that the browser reaches itself", () => {
        expect(mountPage().textContent).toContain("--enable-cors-header");
    });

    it("imports valid UTF-8 JSON into the workflow textarea and stores the original text", async () => {
        const fileText = '{\n    "3": { "class_type" : "CLIPTextEncode", "inputs": { "text": "밤하늘" } }\n}\n';

        const workflow = await uploadWorkflow(fileText);

        expect(workflow.value).toBe(fileText);
        expect(settings.memoryTranslateMedia.comfyConfig.workflow).toBe(fileText);
        expect(recordData("memoryTranslateMedia")).toHaveProperty("comfyConfig.workflow", fileText);
        expect(alertError).not.toHaveBeenCalled();
    });

    it("alerts on invalid JSON and keeps the previous workflow", async () => {
        const workflow = await uploadWorkflow('{ "1": }');

        expect(alertError).toHaveBeenCalledExactlyOnceWith(language.comfyWorkflowInvalidJson);
        expect(workflow.value).toBe(originalWorkflow);
        expect(settings.memoryTranslateMedia.comfyConfig.workflow).toBe(originalWorkflow);
        expect(recordData("memoryTranslateMedia")).toHaveProperty("comfyConfig.workflow", originalWorkflow);
    });

    it("keeps the workflow and raises no alert when the picker is cancelled", async () => {
        const workflow = await uploadWorkflow(null);

        expect(alertError).not.toHaveBeenCalled();
        expect(workflow.value).toBe(originalWorkflow);
        expect(settings.memoryTranslateMedia.comfyConfig.workflow).toBe(originalWorkflow);
        expect(recordData("memoryTranslateMedia")).toHaveProperty("comfyConfig.workflow", originalWorkflow);
    });
});

describe("NovelAI Vibe files", () => {
    const header = {
        version: 1,
        identifier: "novelai-vibe-transfer",
        thumbnail: "data:image/png;base64,AA==",
    };
    const entry = { params: { information_extracted: 0.25 }, encoding: "encoded" };
    const valid = { ...header, encodings: { v4full: { first: entry } } };
    const malformed = [
        ["missing encodings", header],
        ["missing parameters", { ...header, encodings: { v4full: { first: {} } } }],
        ["an invalid alternate model", { ...valid, encodings: { ...valid.encodings, v4curated: { first: null } } }],
    ] as const;

    function openVibe(vibe: unknown, strength?: number[]) {
        installFlatDatabase({
            characters: [],
            sdProvider: "novelai",
            NAIImgModel: "nai-diffusion-4-full",
            NAIImgConfig: {
                reference_mode: "vibe",
                vibe_data: structuredClone(vibe),
                vibe_model_selection: "v4full",
                reference_image_multiple: ["saved"],
                reference_strength_multiple: strength,
                InfoExtracted: 0.25,
            },
        });
        return mountPage();
    }

    it.each(malformed)("keeps Delete available after reopening saved data with %s", async (_, vibe) => {
        const target = openVibe(vibe);
        await tick();
        const config = settings.memoryTranslateMedia.NAIImgConfig;
        expect(config.vibe_data).toEqual(vibe);
        expect(target.textContent).not.toContain("Vibe Model");
        [...target.querySelectorAll("button")].find((button) => button.textContent?.trim() === "Delete")!.click();
        flushSync();
        expect(config.vibe_data).toBeUndefined();
        expect(config.vibe_model_selection).toBeUndefined();
    });

    it("opens a saved Vibe missing the optional strength without changing the record", () => {
        const target = openVibe(valid);
        expect(target.textContent).toContain("Vibe Model");
        const config = settings.memoryTranslateMedia.NAIImgConfig;
        expect(config.reference_strength_multiple).toBeUndefined();
        const slider = target.querySelector<HTMLElement>('[role="slider"]')!;
        expect(slider.getAttribute("aria-valuenow")).toBe("0.5");
        slider.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
        flushSync();
        expect(config.reference_strength_multiple).toEqual([0.6]);
    });

    it("saves only the validated Vibe preview and encodings without resetting unrelated legacy data", async () => {
        const target = openVibe(valid);
        const preview = target.querySelector<HTMLImageElement>('img[alt="Vibe Preview"]')!;
        const compact = { ...valid, thumbnail: "data:image/png;base64,AQ==" };
        const file = { ...compact, image: "A".repeat(4096), name: "source", importInfo: { model: "v4full" } };
        vi.spyOn(util, "selectSingleFile").mockResolvedValueOnce({
            name: "reference.naiv4vibe",
            data: new TextEncoder().encode(JSON.stringify(file)),
        });
        preview.closest("button")!.click();
        await tick();
        flushSync();
        const config = settings.memoryTranslateMedia.NAIImgConfig;
        expect(preview.getAttribute("src")).toBe(compact.thumbnail);
        expect.soft(config.reference_image_multiple).toEqual(["saved"]);
        expect(JSON.stringify(config.vibe_data)).toHaveLength(JSON.stringify(compact).length);
        expect(config.vibe_data).toEqual(compact);
    });

    it.each(malformed)("refuses %s before replacing any saved Vibe fields", async (_, vibe) => {
        const target = openVibe(valid, [0.4]);
        const saved = JSON.stringify(settings.memoryTranslateMedia.NAIImgConfig);
        vi.mocked(alertError).mockClear();
        vi.spyOn(util, "selectSingleFile").mockResolvedValueOnce({
            name: "reference.naiv4vibe",
            data: new TextEncoder().encode(JSON.stringify(vibe)),
        });
        target.querySelector<HTMLImageElement>('img[alt="Vibe Preview"]')!.closest("button")!.click();
        await tick();
        flushSync();
        expect(alertError).toHaveBeenCalledTimes(1);
        expect(JSON.stringify(settings.memoryTranslateMedia.NAIImgConfig)).toBe(saved);
    });
});

it.each(["upload", "model change"] as const)(
    "stores finite NovelAI vibe information and preserves the previous value for malformed information on %s",
    async (action) => {
        vi.useFakeTimers();
        const cases = [
            { model: "v4curated", information: "0.25", expected: 0.25 },
            { model: "v4-5full", information: "not-a-number", expected: 0.25 },
            { model: "v4-5curated", information: "Infinity", expected: 0.25 },
            { model: "v4full", information: 0.75, expected: 0.75 },
        ];
        const encodings = (information: string | number) => ({
            first: { params: { information_extracted: information } },
            second: { params: { information_extracted: 0.99 } },
        });
        const vibe = {
            version: 1,
            identifier: "novelai-vibe-transfer",
            thumbnail: "data:image/png;base64,AA==",
            encodings: Object.fromEntries(cases.map(({ model, information }) => [model, encodings(information)])),
        };
        installFlatDatabase({
            characters: [],
            sdProvider: "novelai",
            NAIImgModel: "nai-diffusion-4-full",
            NAIImgConfig: {
                reference_mode: "vibe",
                InfoExtracted: 0.65,
                reference_strength_multiple: [0.7],
                ...(action === "model change" ? { vibe_data: vibe, vibe_model_selection: "v4full" } : {}),
            },
        });
        const target = document.createElement("div");
        document.body.append(target);
        mounted.push(mount(ImageGenerationSettings, { target }));
        flushSync();
        const picker = vi.spyOn(util, "selectSingleFile");

        for (const { model, information, expected } of cases) {
            if (action === "upload") {
                picker.mockResolvedValueOnce({
                    name: "reference.naiv4vibe",
                    data: new TextEncoder().encode(
                        JSON.stringify({ ...vibe, encodings: { v4full: encodings(information) } }),
                    ),
                });
                const upload = [...target.querySelectorAll("button")].find(
                    (button) =>
                        button.querySelector('img[alt="Vibe Preview"]') || button.textContent?.includes("Upload"),
                )!;
                upload.click();
                await tick();
            } else {
                const select = [...target.querySelectorAll("select")].find((node) =>
                    [...node.options].some((option) => option.value === "v4full"),
                )!;
                changeSelect(select, model);
            }
            flushSync();
            const config = settings.memoryTranslateMedia.NAIImgConfig;
            expect(config.InfoExtracted, `${action}: ${information}`).toBe(expected);
            expect(JSON.parse(JSON.stringify(config)).InfoExtracted).toBe(expected);
            expect(config.vibe_model_selection).toBe(action === "upload" ? "v4full" : model);
        }
    },
);

it("offers finite Vibe information as numbers and refuses an injected invalid selection", async () => {
    installFlatDatabase({
        characters: [],
        sdProvider: "novelai",
        NAIImgModel: "nai-diffusion-4-full",
        NAIImgConfig: { reference_mode: "vibe", InfoExtracted: 0.65, reference_strength_multiple: [0.7] },
    });
    const target = document.createElement("div");
    document.body.append(target);
    mounted.push(mount(ImageGenerationSettings, { target }));
    flushSync();
    const vibe = {
        version: 1,
        identifier: "novelai-vibe-transfer",
        thumbnail: "data:image/png;base64,AA==",
        encodings: {
            v4full: {
                first: { params: { information_extracted: 0.25 }, encoding: "first" },
                overflow: { params: { information_extracted: "overflow" }, encoding: "retained" },
                blank: { params: { information_extracted: " " }, encoding: "blank" },
                zero: { params: { information_extracted: 0 }, encoding: "zero" },
                second: { params: { information_extracted: "0.50" }, encoding: "second" },
            },
        },
    };
    vi.spyOn(util, "selectSingleFile").mockResolvedValueOnce({
        name: "reference.naiv4vibe",
        data: new TextEncoder().encode(JSON.stringify(vibe).replace('"overflow"}', "1e400}")),
    });
    [...target.querySelectorAll("button")].find((button) => button.textContent?.includes("Upload"))!.click();
    await tick();
    flushSync();
    const config = settings.memoryTranslateMedia.NAIImgConfig;
    const select = [...target.querySelectorAll("select")].find((node) =>
        [...node.options].some((option) => option.value === "0.25"),
    )!;
    expect(config.InfoExtracted).toBe(0.25);
    expect(select.value).toBe("0.25");
    expect.soft([...select.options].map((option) => option.value)).toEqual(["0.25", "0", "0.5"]);
    expect(Object.keys(config.vibe_data.encodings.v4full)).toEqual(["first", "overflow", "blank", "zero", "second"]);
    expect(config.vibe_data.encodings.v4full.overflow.encoding).toBe("retained");
    expect(config.vibe_data.encodings.v4full.overflow.params.information_extracted).toBe(Infinity);

    function choose(value: string) {
        changeSelect(select, value);
        flushSync();
    }
    choose("0");
    expect(config.InfoExtracted).toBe(0);
    choose("0.5");
    expect(config.InfoExtracted).toBe(0.5);
    expect(config.vibe_data.encodings.v4full.second.params.information_extracted).toBe("0.50");
    const invalid = document.createElement("option");
    invalid.value = "Infinity";
    select.append(invalid);
    choose("Infinity");
    expect(config.InfoExtracted).toBe(0.5);
    expect(JSON.parse(JSON.stringify(config)).InfoExtracted).toBe(0.5);
});

it("sorts WaveSpeed models by display name, falling back to the model id for a missing name", async () => {
    vi.mocked(auxFetch.auxFetchJson).mockResolvedValueOnce({
        ok: true,
        status: 200,
        data: {
            code: 200,
            data: [
                { model_id: "a", name: "Zulu", type: "text-to-image", base_price: 1 },
                { model_id: "Middle", type: "image-to-image", base_price: 1 },
                { name: "Missing id", type: "text-to-image", base_price: 1 },
                { model_id: "with-loras", name: "Alpha", type: "text-to-image", base_price: 1 },
            ],
        },
    });
    const { target } = await render();
    const options = [...target.querySelectorAll<HTMLOptionElement>("option")].filter((option) =>
        option.textContent.includes("(price:"),
    );
    expect(options.map((option) => option.value)).toEqual(["with-loras", "Middle", "a"]);
    expect(options[1].textContent.trim()).toMatch(/^Middle /);
    expect(alertError).not.toHaveBeenCalled();
    expect(writes).not.toHaveBeenCalled();
});

describe("reference image uploads", () => {
    const preview = (target: HTMLElement) => target.querySelector<HTMLImageElement>('img[alt="Base Preview"]');
    const upload = (target: HTMLElement) =>
        preview(target)?.closest("button") ??
        [...target.querySelectorAll("button")].find((button) => button.textContent?.trim() === "UploadImage")!;
    const chooseImages = (...values: number[]) => {
        const pick = vi.spyOn(util, "selectSingleFile");
        for (const value of values) pick.mockResolvedValueOnce({ name: "reference.png", data: Uint8Array.of(value) });
    };
    function heldSave() {
        let finish!: (asset: string) => void;
        let fail!: (error: Error) => void;
        const answer = new Promise<string>((resolve, reject) => ([finish, fail] = [resolve, reject]));
        return { answer, finish, fail };
    }
    async function waveSpeed() {
        Object.assign(settings.secrets.wavespeedImage, {
            model: "reference",
            reference_mode: "image",
            reference_image: "assets/current.png",
            reference_base64image: "AA==",
        });
        const page = await render();
        await tick();
        return page;
    }

    beforeEach(() => {
        vi.mocked(alertError).mockClear();
        vi.spyOn(globalApi, "getFileSrc").mockImplementation(async (path) => "/" + path);
        // The reference tiles read a thumbnail variant; these cases follow which upload it shows, not its size.
        vi.spyOn(globalApi, "getThumbSrc").mockImplementation(async (path) => "/" + path);
    });

    it("keeps only the latest WaveSpeed asset when an older save finishes last", async () => {
        vi.useFakeTimers();
        const { target } = await waveSpeed();
        const older = heldSave();
        const newer = heldSave();
        chooseImages(1, 2);
        const save = vi
            .spyOn(globalApi, "saveAsset")
            .mockReturnValueOnce(older.answer)
            .mockReturnValueOnce(newer.answer);
        upload(target).click();
        await tick();
        upload(target).click();
        await tick();
        expect(save.mock.calls.map(([bytes]) => bytes)).toEqual([Uint8Array.of(1), Uint8Array.of(2)]);

        newer.finish("assets/newer.png");
        await tick();
        older.finish("assets/older.png");
        await vi.advanceTimersByTimeAsync(0);
        flushSync();
        expect(settings.secrets.wavespeedImage).toMatchObject({
            reference_image: "assets/newer.png",
            reference_base64image: "",
        });
        expect(preview(target)?.getAttribute("src")).toBe("/assets/newer.png");
    });

    it("keeps a WaveSpeed reference when switching between image-to-image models", async () => {
        const { selectModel, target } = await waveSpeed();
        selectModel("another-reference");
        expect(settings.secrets.wavespeedImage).toMatchObject({
            reference_mode: "image",
            reference_image: "assets/current.png",
            reference_base64image: "AA==",
        });
        expect(preview(target)?.getAttribute("src")).toBe("/assets/current.png");
    });

    it.each(["Delete", "selecting a text-to-image model"] as const)(
        "keeps a WaveSpeed reference clear after %s during a save",
        async (action) => {
            const { target, button, selectModel } = await waveSpeed();
            const savingImage = heldSave();
            chooseImages(1);
            const save = vi.spyOn(globalApi, "saveAsset").mockReturnValueOnce(savingImage.answer);
            upload(target).click();
            await tick();
            expect(save).toHaveBeenCalledOnce();

            if (action === "Delete") button("Delete").click();
            else selectModel("with-loras");
            savingImage.finish("assets/stale.png");
            await tick();
            expect(settings.secrets.wavespeedImage.reference_mode).toBe(action === "Delete" ? "image" : "");
            expect(settings.secrets.wavespeedImage.reference_image).toBeUndefined();
            expect(settings.secrets.wavespeedImage.reference_base64image).toBeUndefined();
            expect(preview(target)).toBeNull();
        },
    );

    it("keeps the saved reference when an upload finishes after Image Generation Settings closes", async () => {
        const { target } = await waveSpeed();
        const savingImage = heldSave();
        chooseImages(1);
        const save = vi.spyOn(globalApi, "saveAsset").mockReturnValueOnce(savingImage.answer);
        upload(target).click();
        await tick();
        expect(save).toHaveBeenCalledOnce();

        await unmount(mounted.pop()!);
        savingImage.finish("assets/stale.png");
        await tick();
        expect(settings.secrets.wavespeedImage).toMatchObject({
            reference_image: "assets/current.png",
            reference_base64image: "AA==",
        });
    });

    const slots = [
        { slot: "character reference", image: "character_image", bytes: "character_base64image" },
        { slot: "image to image", image: "image", bytes: "base64image" },
    ] as const;

    function novelAi(image: string, bytes: string) {
        installFlatDatabase({
            characters: [],
            sdProvider: "novelai",
            NAIImgModel: "nai-diffusion-4-5-full",
            NAII2I: image === "image",
            NAIImgConfig: {
                reference_mode: image === "image" ? "" : "character",
                [image]: "assets/current.png",
                [bytes]: "AA==",
            },
        });
        return mountPage();
    }

    it.each(slots)("stores the new NovelAI $slot asset without retaining inline bytes", async ({ image, bytes }) => {
        const target = novelAi(image, bytes);
        await tick();
        vi.spyOn(util, "selectSingleFile").mockResolvedValueOnce({ name: "input.png", data: new Uint8Array(3072) });
        vi.spyOn(globalApi, "saveAsset").mockResolvedValueOnce("assets/new.png");
        upload(target).click();
        await tick();
        await tick();
        const config = settings.memoryTranslateMedia.NAIImgConfig;
        expect(config[image]).toBe("assets/new.png");
        expect(config[bytes]).toHaveLength(0);
    });

    it.each(slots)("keeps a deleted NovelAI $slot clear when its save finishes", async ({ image, bytes }) => {
        const target = novelAi(image, bytes);
        await tick();
        const savingImage = heldSave();
        chooseImages(1);
        const save = vi.spyOn(globalApi, "saveAsset").mockReturnValueOnce(savingImage.answer);
        upload(target).click();
        await tick();
        expect(save).toHaveBeenCalledOnce();

        [...target.querySelectorAll("button")].find((button) => button.textContent?.trim() === "Delete")!.click();
        savingImage.finish("assets/stale.png");
        await tick();
        expect(settings.memoryTranslateMedia.NAIImgConfig[image]).toBeUndefined();
        expect(settings.memoryTranslateMedia.NAIImgConfig[bytes]).toBeUndefined();
        expect(preview(target)).toBeNull();
    });

    // A rejection nobody handles also fails these cases: Vitest fails the run on it.
    it("shows a failed WaveSpeed save and keeps the saved reference", async () => {
        const { target } = await waveSpeed();
        const failure = new Error("Storage is full");
        chooseImages(1);
        vi.spyOn(globalApi, "saveAsset").mockRejectedValueOnce(failure);
        upload(target).click();
        await settle();
        expect(alertError).toHaveBeenCalledExactlyOnceWith(failure);
        expect(settings.secrets.wavespeedImage).toMatchObject({
            reference_image: "assets/current.png",
            reference_base64image: "AA==",
        });
    });

    it.each(["a newer upload replaced it", "the page closed"])(
        "shows nothing for a failed save once %s",
        async (end) => {
            const { target } = await waveSpeed();
            const stale = heldSave();
            const newer = heldSave();
            chooseImages(1, 2);
            const save = vi
                .spyOn(globalApi, "saveAsset")
                .mockReturnValueOnce(stale.answer)
                .mockReturnValueOnce(newer.answer);
            upload(target).click();
            await tick();
            expect(save).toHaveBeenCalledOnce();

            const closed = end === "the page closed";
            if (closed) {
                await unmount(mounted.pop()!);
            } else {
                upload(target).click();
                await tick();
                expect(save).toHaveBeenCalledTimes(2);
            }
            stale.fail(new Error("Storage is full"));
            await settle();
            expect(alertError).not.toHaveBeenCalled();

            newer.finish("assets/newer.png");
            await settle();
            expect(settings.secrets.wavespeedImage.reference_image).toBe(
                closed ? "assets/current.png" : "assets/newer.png",
            );
        },
    );
});

describe("reference image preview thumbnails", () => {
    const shown = (target: HTMLElement) =>
        [...target.querySelectorAll('img[alt="Base Preview"]')].map((image) => image.getAttribute("src"));

    beforeEach(() => {
        vi.spyOn(globalApi, "getFileSrc").mockImplementation(async (path) => `/${path}`);
        vi.spyOn(globalApi, "getThumbSrc").mockImplementation(async (path, size) => `/${path}?w=${size}`);
    });

    it("uses 256-pixel thumbnails for the NovelAI character reference and image-to-image tiles", async () => {
        installFlatDatabase({
            characters: [],
            sdProvider: "novelai",
            NAIImgModel: "nai-diffusion-4-5-full",
            NAII2I: true,
            NAIImgConfig: {
                reference_mode: "character",
                character_image: "assets/character.png",
                image: "assets/input.png",
            },
        });
        const target = mountPage();
        await tick();

        expect(shown(target)).toEqual(["/assets/character.png?w=256", "/assets/input.png?w=256"]);
        expect(globalApi.getFileSrc).not.toHaveBeenCalled();
    });

    it("uses a 256-pixel thumbnail for the WaveSpeed reference tile", async () => {
        Object.assign(settings.secrets.wavespeedImage, {
            model: "reference",
            reference_mode: "image",
            reference_image: "assets/reference.png",
        });
        const { target } = await render();
        await tick();

        expect(shown(target)).toEqual(["/assets/reference.png?w=256"]);
        expect(globalApi.getFileSrc).not.toHaveBeenCalled();
    });
});

describe("WaveSpeed LoRA editing", () => {
    it("two clean editors follow alternating remote records without saving on mount or adoption", async () => {
        const first = await render();
        const second = await render();
        expect(first.rows()).toEqual(initial);
        expect(second.rows()).toEqual(initial);
        expect(writes).not.toHaveBeenCalled();

        for (const [index, incoming] of [remoteA, remoteB, remoteA, remoteB].entries()) {
            receive(incoming, `remote-${index}`);
            expect(first.rows()).toEqual(incoming);
            expect(second.rows()).toEqual(incoming);
            expect(first.target.textContent).not.toContain(language.wavespeedLoraConflict);
            expect(second.target.textContent).not.toContain(language.wavespeedLoraConflict);
            expect(saved()).toEqual(incoming);
            expect(writes).not.toHaveBeenCalled();
        }
    });

    it("keeps an unacknowledged draft on conflict, saves the next edit, and loads saved rows without saving", async () => {
        const dirty = await render();
        const clean = await render();
        dirty.editPath("owner/my-draft");
        const draft = [{ path: "owner/my-draft", scale: 1 }];
        expect(writes.mock.calls).toEqual([[draft]]);
        expect(saved()).toEqual(draft);

        for (const [index, incoming] of [remoteA, remoteB].entries()) {
            receive(incoming, `remote-${index}`);
            expect(dirty.rows()).toEqual(draft);
            expect(dirty.target.querySelector('[role="status"]')?.textContent).toContain(
                language.wavespeedLoraConflict,
            );
            expect(dirty.button(language.wavespeedLoraUseSaved)).toBeDefined();
            expect(clean.rows()).toEqual(incoming);
            expect(clean.target.textContent).not.toContain(language.wavespeedLoraConflict);
            expect(saved()).toEqual(incoming);
            expect(writes.mock.calls).toEqual([[draft]]);
        }

        dirty.increaseScale();
        const edited = [{ path: "owner/my-draft", scale: 1.1 }];
        expect(writes.mock.calls).toEqual([[draft], [edited]]);
        expect(saved()).toEqual(edited);
        expect(dirty.target.textContent).not.toContain(language.wavespeedLoraConflict);

        receive(remoteA, "remote-after-edit");
        expect(dirty.rows()).toEqual(edited);
        expect(dirty.target.textContent).toContain(language.wavespeedLoraConflict);
        dirty.button(language.wavespeedLoraUseSaved).click();
        flushSync();
        expect(dirty.rows()).toEqual(remoteA);
        expect(dirty.target.textContent).not.toContain(language.wavespeedLoraConflict);
        expect(saved()).toEqual(remoteA);
        receive(remoteB, "remote-after-load");
        expect(dirty.rows()).toEqual(remoteB);
        expect(clean.rows()).toEqual(remoteB);
        expect(writes.mock.calls).toEqual([[draft], [edited]]);
    });

    it("follows remote LoRAs after its own save is acknowledged by a completed cycle and a new revision", async () => {
        const editor = await render();
        editor.editPath("owner/acknowledged");
        const own = [{ path: "owner/acknowledged", scale: 1 }];
        expect(saved()).toEqual(own);
        saving.state = true;
        flushSync();
        receive(own, "own-save-acknowledged");
        saving.state = false;
        flushSync();

        receive(remoteA, "remote-after-acknowledgement");
        expect(editor.rows()).toEqual(remoteA);
        expect(editor.target.textContent).not.toContain(language.wavespeedLoraConflict);
        expect(saved()).toEqual(remoteA);
        expect(writes.mock.calls).toEqual([[own]]);
    });

    it("resets LoRAs when the user selects a model without LoRA support", async () => {
        const editor = await render();
        expect(saved()).toEqual(initial);
        expect(writes).not.toHaveBeenCalled();
        editor.selectModel("without-loras");
        expect(settings.secrets.wavespeedImage.model).toBe("without-loras");
        expect(settings.secrets.wavespeedImage.loras ?? []).toEqual([]);
        // Returning to a compatible model must not republish the previous rows.
        editor.selectModel("with-loras");
        expect(settings.secrets.wavespeedImage.model).toBe("with-loras");
        expect(editor.rows()).toEqual([]);
        expect(settings.secrets.wavespeedImage.loras ?? []).toEqual([]);
    });
});
