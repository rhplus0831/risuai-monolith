<script lang="ts">
    import { language } from "src/lang";
    import TextInput from "../UI/GUI/TextInput.svelte";
    import TextAreaInput from "../UI/GUI/TextAreaInput.svelte";
    import Button from "../UI/GUI/Button.svelte";
    import { jsonOutputTrimmer, selectSingleFile } from "src/ts/util";
    import { requestChatData } from "src/ts/process/request/request";
    import { alertError } from "src/ts/alert";
    import SelectInput from "../UI/GUI/SelectInput.svelte";
    import NumberInput from "../UI/GUI/NumberInput.svelte";

    /**
     * Multimodal image-text translation through `src/ts/process/request/request.ts`
     * `requestChatData` in translate mode. Auto uses the full image; manual uses a
     * selected region. The JSON result drives translated text overlays on the canvas.
     * Mounted by `src/lib/Playground/PlaygroundMenu.svelte` for `PlaygroundStore` id 10.
     */

    const autoPrompt =
        'extract text chunk from the image, with all the positions and background color, and translate them to {{slot}} in a JSON format.Format of: \n\n [\n  {\n    "bg_hex_color": string\n    "content": string\n    "text_hex_color": string,\n    "x_max": number,\n    "x_min": number,\n    "y_max": number,\n    "y_min": number\n    "translation": string,\n  }\n]\n\n each properties is:\n - x_min, y_min, x_max, y_max: range of 0 (most left/top point of the image) to 1 (most bottom/right point of the image), it is the bounding boxes of the original text chunk.\n - bg_hex_color is the color of the background.\n - text_hex_color is the color of the text.\n - translation is the translated text.\n - content is the original text chunk.'.replace(
            /\n/g,
            "\\n",
        );
    const manualPrompt =
        `extract text from the image, and translate it to {{slot}} in a JSON format. Format of: \n\n{\n  "content": string,\n  "translation": string\n}\n\n each properties is:\n - content: the original text chunk.\n - translation: the translated text.`.replace(
            /\n/g,
            "\\n",
        );

    let mode = $state<"auto" | "manual">("auto");
    let fontSize = $state(0);
    let selLang = $state("en");
    let prompt = $derived(mode === "auto" ? autoPrompt : manualPrompt);
    let canvas: HTMLCanvasElement;
    let ctx: CanvasRenderingContext2D;
    let inputImage = $state<HTMLImageElement>();
    let output = $state("");
    let loading = $state(false);
    const canCrop = $derived(mode === "manual" && !!inputImage && !loading);
    let dragStart = $state<{ pointerId: number; x: number; y: number } | null>(null);
    let selection = $state({ left: 0, top: 0, width: 0, height: 0 });
    let fontFamily = $state("Arial");

    async function selectFile() {
        const file = await selectSingleFile(["png", "jpg", "jpeg", "gif", "webp", "avif"]);
        if (!file) return false;

        if (!ctx) {
            ctx = canvas.getContext("2d");
        }
        const img = new Image();
        //@ts-expect-error Uint8Array buffer type (ArrayBufferLike) is incompatible with BlobPart's ArrayBuffer
        const url = URL.createObjectURL(new Blob([file.data]));
        img.src = url;
        try {
            // Later draws use the decoded image, not its URL.
            await img.decode();
        } finally {
            URL.revokeObjectURL(url);
        }
        canvas.width = img.width;
        canvas.height = img.height;
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        inputImage = img;
        dragStart = null;
        selection = { left: 0, top: 0, width: 0, height: 0 };
        output = "";
        return true;
    }

    async function run(action: "open" | "translate") {
        if (loading) {
            return;
        }
        loading = true;
        try {
            if (action === "open" || mode === "auto") {
                const selected = await selectFile();
                if (!selected || action === "open") return;
            }

            let data: string = "";

            let [x_min, y_min, x_max, y_max] = [0, 0, 1, 1];
            if (mode === "auto") {
                data = canvas.toDataURL("image/png");
            } else {
                const rect = canvas.getBoundingClientRect();
                if (!inputImage || !rect.width || !rect.height) return;
                const scaleX = canvas.width / rect.width;
                const scaleY = canvas.height / rect.height;
                const left = Math.round(selection.left * scaleX);
                const top = Math.round(selection.top * scaleY);
                const right = Math.round((selection.left + selection.width) * scaleX);
                const bottom = Math.round((selection.top + selection.height) * scaleY);
                const width = right - left;
                const height = bottom - top;
                if (width <= 0 || height <= 0) return;
                x_min = left / canvas.width;
                y_min = top / canvas.height;
                x_max = right / canvas.width;
                y_max = bottom / canvas.height;

                const slicedCanvas = document.createElement("canvas");
                slicedCanvas.width = width;
                slicedCanvas.height = height;
                const slicedCtx = slicedCanvas.getContext("2d");
                if (!slicedCtx) {
                    return alertError("Failed to create canvas context");
                }
                slicedCtx.drawImage(inputImage, left, top, width, height, 0, 0, width, height);
                data = slicedCanvas.toDataURL("image/png");
            }

            const schema =
                mode === "auto"
                    ? {
                          $schema: "https://json-schema.org/draft/2020-12/schema",
                          additionalProperties: false,
                          type: "ARRAY",
                          items: {
                              type: "object",
                              additionalProperties: false,
                              properties: {
                                  y_min: {
                                      type: "number",
                                  },
                                  x_min: {
                                      type: "number",
                                  },
                                  y_max: {
                                      type: "number",
                                  },
                                  x_max: {
                                      type: "number",
                                  },
                                  bg_hex_color: {
                                      type: "string",
                                  },
                                  text_hex_color: {
                                      type: "string",
                                  },
                                  content: {
                                      type: "string",
                                  },
                                  translation: {
                                      type: "string",
                                  },
                              },
                              required: [
                                  "y_min",
                                  "x_min",
                                  "y_max",
                                  "x_max",
                                  "content",
                                  "translation",
                                  "bg_hex_color",
                                  "text_hex_color",
                              ],
                          },
                      }
                    : {
                          //auto
                          $schema: "https://json-schema.org/draft/2020-12/schema",
                          type: "object",
                          additionalProperties: false,
                          properties: {
                              content: {
                                  type: "string",
                              },
                              translation: {
                                  type: "string",
                              },
                              bg_hex_color: {
                                  type: "string",
                              },
                              text_hex_color: {
                                  type: "string",
                              },
                          },
                          required: ["content", "translation", "bg_hex_color", "text_hex_color"],
                      };

            const d = await requestChatData(
                {
                    formated: [
                        {
                            role: "user",
                            content: prompt.replace("{{slot}}", selLang),
                            multimodals: [
                                {
                                    type: "image",
                                    base64: data,
                                },
                            ],
                        },
                    ],
                    bias: {},
                    tools: [],
                    allowConfiguredTools: true,
                    schema: JSON.stringify(schema),
                },
                "translate",
            );

            if (d.type === "streaming" || d.type === "multiline") {
                return alertError("This model is not supported in the playground");
            }

            if (d.type !== "success") {
                return alertError(d.result);
            }

            const resultParsed = JSON.parse(jsonOutputTrimmer(d.result));
            if (mode === "manual") {
                let outputObj: any[] = [];
                if (output) {
                    try {
                        outputObj = JSON.parse(output);
                    } catch (error) {}
                }
                outputObj.push({
                    x_min: x_min,
                    y_min: y_min,
                    x_max: x_max,
                    y_max: y_max,
                    bg_hex_color: resultParsed.bg_hex_color,
                    text_hex_color: resultParsed.text_hex_color,
                    content: resultParsed.content,
                    translation: resultParsed.translation,
                    center: true,
                    fontSize: fontSize, //0 = auto
                });
                output = JSON.stringify(outputObj, null, 2);
            } else {
                output = JSON.stringify(resultParsed, null, 2);
            }
            render();
        } catch (error) {
            alertError(error instanceof Error ? error : String(error));
        } finally {
            loading = false;
        }
    }

    function editOutput(value: string) {
        if (value === output) return;
        output = value;
        // Clearing can unmount the editor without firing a change event.
        if (!output) render();
    }

    function render() {
        if (!inputImage) return;
        try {
            drawOverlay();
        } catch (error) {
            alertError(error instanceof Error ? error : String(error));
        }
    }

    function drawOverlay() {
        const data = output.trim() ? JSON.parse(output) : [];
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(inputImage, 0, 0, canvas.width, canvas.height);

        for (const item of data) {
            let [x_min, y_min, x_max, y_max] = [item.x_min, item.y_min, item.x_max, item.y_max];

            if (x_min <= 1) {
                x_min *= canvas.width;
                y_min *= canvas.height;
                x_max *= canvas.width;
                y_max *= canvas.height;
            }

            ctx.fillStyle = item.bg_hex_color;
            ctx.fillRect(x_min, y_min, x_max - x_min, y_max - y_min);
            // ctx.fillStyle = item.text_hex_color;
            // ctx.fillText(item.translation, x_min, y_min);

            //make text wrap, and fit the text in the box
            const text = item.translation;
            const maxWidth = x_max - x_min;
            const maxHeight = y_max - y_min;
            const textSizes = [
                288, 216, 192, 144, 120, 108, 96, 84, 76, 72, 68, 64, 60, 56, 52, 48, 44, 40, 36, 32, 28, 24, 20, 18,
                16, 14, 12, 10,
            ];
            let lineHeight = 0;
            let fillText: [string, number, number][] = [];
            for (let i = 0; i < textSizes.length; i++) {
                let fontSize = textSizes[i];
                if (item.fontSize && item.fontSize < fontSize) {
                    fontSize = item.fontSize;
                }
                ctx.font = `${fontSize}px ${fontFamily}`;
                fillText = [];
                lineHeight = fontSize * 1.2;
                let words = text.split(/[\n\r\s]+/);
                let line = "";
                let y = y_min + lineHeight;
                for (let n = 0; n < words.length; n++) {
                    let testLine = line + words[n] + " ";
                    let metrics = ctx.measureText(testLine);
                    let testWidth = metrics.width;

                    if (ctx.measureText(words[n]).width > maxWidth) {
                        y = y_max + 1; //to avoid rendering text that is too long
                        continue;
                    }
                    if (testWidth > maxWidth && n > 0) {
                        ctx.fillStyle = item.text_hex_color;
                        let x = x_min;
                        if (item.center) {
                            x = x_min + (maxWidth - ctx.measureText(line).width) / 2;
                        }
                        fillText.push([line, x, y]);
                        line = words[n] + " ";
                        y += lineHeight;
                    } else {
                        line = testLine;
                    }
                }
                if (y > y_max) {
                    continue;
                }
                ctx.fillStyle = item.text_hex_color;
                let x = x_min;
                if (item.center) {
                    x = x_min + (maxWidth - ctx.measureText(line).width) / 2;
                }
                fillText.push([line, x, y]);
                break;
            }

            for (const [textLine, x, y] of fillText) {
                ctx.fillText(textLine, x, y);
            }
        }
    }

    function canvasPoint(event: PointerEvent) {
        const rect = canvas.getBoundingClientRect();
        return {
            x: Math.max(0, Math.min(rect.width, event.clientX - rect.left)),
            y: Math.max(0, Math.min(rect.height, event.clientY - rect.top)),
        };
    }

    function updateCrop(event: PointerEvent) {
        if (dragStart?.pointerId !== event.pointerId) return;
        const { x, y } = canvasPoint(event);
        selection = {
            left: Math.min(x, dragStart.x),
            top: Math.min(y, dragStart.y),
            width: Math.abs(x - dragStart.x),
            height: Math.abs(y - dragStart.y),
        };
        if (event.type === "pointerup") dragStart = null;
    }

    function cancelCrop(event: PointerEvent) {
        // A normal release also loses capture, after the selection has been committed.
        if (dragStart?.pointerId !== event.pointerId) return;
        dragStart = null;
        selection = { left: 0, top: 0, width: 0, height: 0 };
    }
</script>

<SelectInput bind:value={mode} disabled={loading} className="w-1/2">
    <option value="auto">{"auto"}</option>
    <option value="manual">{"manual"}</option>
</SelectInput>

<span class="text-textcolor text-lg mt-4">{language.destinationLanguage}</span>
<TextInput bind:value={selLang} />

<span class="text-textcolor text-lg mt-4">{language.prompt}</span>
<TextAreaInput bind:value={prompt} />

<span class="text-textcolor text-lg mt-4">{language.font}</span>
<TextInput bind:value={fontFamily} onchange={render} />

<span class="text-textcolor text-lg mt-4">fontSize</span>
<NumberInput bind:value={fontSize} />

{#if mode === "manual"}
    <Button className="mt-4" disabled={loading} onclick={() => run("open")}>
        {language.image}
    </Button>
{/if}

<Button
    className="mt-4"
    disabled={loading || (mode === "manual" && (!!dragStart || !selection.width || !selection.height))}
    onclick={() => run("translate")}
>
    {loading ? "loading" : language.imageTranslation}
</Button>

{#if output}
    <span class="text-textcolor text-lg mt-4">JSON</span>
    <TextAreaInput
        bind:value={() => output, editOutput}
        className="overflow-x-auto"
        onchange={() => output && render()}
    />
{/if}

<div class="relative mt-2">
    <canvas
        bind:this={canvas}
        class:blur-effect={loading && mode === "auto"}
        style:touch-action={canCrop ? "pinch-zoom" : null}
        onpointerdown={(event) => {
            if (!canCrop || dragStart || event.button !== 0) return;
            canvas.setPointerCapture(event.pointerId);
            dragStart = { pointerId: event.pointerId, ...canvasPoint(event) };
            selection = { left: dragStart.x, top: dragStart.y, width: 0, height: 0 };
        }}
        onpointermove={updateCrop}
        onpointerup={updateCrop}
        onpointercancel={cancelCrop}
        onlostpointercapture={cancelCrop}
    ></canvas>
    <div
        class="absolute pointer-events-none z-10 opacity-50 bg-blue-500"
        class:hidden={mode !== "manual"}
        style:left="{selection.left}px"
        style:top="{selection.top}px"
        style:width="{selection.width}px"
        style:height="{selection.height}px"
        class:backdrop-blur={loading && mode === "manual"}
    ></div>
</div>

<style>
    .blur-effect {
        filter: blur(5px);
        animation: blur-animation 1s infinite alternate;
    }
    .backdrop-blur {
        backdrop-filter: blur(5px);
        animation: backdrop-blur-animation 1s infinite alternate;
        transition: background-color 0.3s ease;
    }
    @keyframes blur-animation {
        0% {
            filter: blur(5px);
        }
        50% {
            filter: blur(10px);
        }
        100% {
            filter: blur(5px);
        }
    }
    @keyframes backdrop-blur-animation {
        0% {
            backdrop-filter: blur(5px);
            background-color: rgb(59 130 246 / 50%);
        }
        50% {
            backdrop-filter: blur(10px);
            background-color: rgb(59 130 246 / 70%);
        }
        100% {
            backdrop-filter: blur(5px);
            background-color: rgb(59 130 246 / 50%);
        }
    }
</style>
