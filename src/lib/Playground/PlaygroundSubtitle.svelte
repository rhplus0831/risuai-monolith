<script lang="ts">
    import type { AutomaticSpeechRecognitionPipeline } from "@huggingface/transformers";
    import { onDestroy } from "svelte";
    import { settings } from "src/ts/storage/settingsViews.svelte";
    import { initTransformers } from "src/ts/process/transformers";
    import { auxFetch } from "src/ts/network/auxFetch";
    import { language } from "src/lang";
    import TextInput from "../UI/GUI/TextInput.svelte";
    import TextAreaInput from "../UI/GUI/TextAreaInput.svelte";
    import Button from "../UI/GUI/Button.svelte";
    import { getModelInfoForMode, LLMFlags } from "src/ts/model/modellist";
    import {
        requestChatData,
        type requestDataResponse,
        type StreamResponseChunk,
    } from "src/ts/process/request/request";
    import { asBuffer, selectFileByDom, sleepAbortable } from "src/ts/util";
    import { alertError, alertSelect } from "src/ts/alert";
    import { risuChatParser } from "src/ts/parser/parser.svelte";
    import { AppendableBuffer, downloadFile, getLanguageCodes } from "src/ts/globalApi.svelte";
    import SelectInput from "../UI/GUI/SelectInput.svelte";
    import OptionInput from "../UI/GUI/OptionInput.svelte";
    import sendSound from "../../etc/send.mp3";

    /**
     * Creates subtitles from an LLM's audio/video input, OpenAI Whisper via
     * `src/ts/network/auxFetch.ts`, or local Transformers Whisper. Whisper output then
     * passes through an LLM translation request; the result supports WebVTT preview
     * and WebVTT/SRT download.
     * Mounted by `src/lib/Playground/PlaygroundMenu.svelte` for `PlaygroundStore` id 9.
     */

    let LLMModePrompt =
        "Transcribe and create a caption and timestamp of it, according to the user's audio or video input. inside a markdown code block. (prefix ```webvtt / postfix ```)\n\nFormat\n```\n[TIME] CONTENT\n```\n\nExample\n```\n[00:00] Hildy!\n[00:01] How are you?\n[00:03] Tell me, is the lord of the universe in?\n[00:07] Somebody must've stolen the crown jewels\n```\n\nStep 2. Generate another subtitle, this time, as a translation to {{slot}}, with same format with Step 1., using step 1 as ref.\n\n The translation must be in natural {{slot}}.\n\n Now, start (Hint: media length is {{slot::time}})";
    let WhisperModePrompt =
        "```\n{{slot::data}}\n``` Translate the following WEBVTT to natural {{slot}}, with keeping the timestamp and header, inside a markdown code block. (prefix ``` / postfix ```)";

    let selLang = $state(settings.ui.language);
    let prompt = $state(LLMModePrompt);
    let modelInfo = $derived(getModelInfoForMode("model"));
    let outputText = $state("");
    let fileB64 = $state("");
    let vttB64 = $state("");
    let mode = $state("llm");
    let sourceLang = $state("en");
    let running = $state(false);

    type SubtitleRun = {
        id: number;
        controller: AbortController;
        probe?: { video: HTMLVideoElement; objectUrl?: string };
        audioContext?: AudioContext;
        reader?: ReadableStreamDefaultReader<StreamResponseChunk>;
        transcriber?: AutomaticSpeechRecognitionPipeline;
        inferenceActive: boolean;
        pipelineRetired: boolean;
    };

    const videoExtensions = ["mp4", "webm", "mkv", "avi", "mov"];
    const mediaExtensions = ["mp3", "ogg", "wav", "flac", ...videoExtensions];
    // Transformers keeps WHISPER_LANGUAGE_MAPPING private. The picker test checks these codes against the model.
    const whisperLanguages = (
        "af am ar as az ba be bg bn bo br bs ca cs cy da de el en es et eu fa fi fo fr gl gu ha haw he hi hr " +
        "ht hu hy id is it ja jw ka kk km kn ko la lb ln lo lt lv mg mi mk ml mn mr ms mt my ne nl nn no oc " +
        "pa pl ps pt ro ru sa sd si sk sl sn so sq sr su sv sw ta te tg th tk tl tr tt uk ur uz vi yi yo zh"
    ).split(" ");

    function mediaExtension(file: File) {
        return file.name.split(".").pop().toLowerCase();
    }

    async function readMedia(file: File) {
        const ext = mediaExtension(file);
        const type = videoExtensions.includes(ext) ? "video" : "audio";
        const data = Buffer.from(await file.arrayBuffer()).toString("base64");
        return { type, base64: `data:${type}/${ext};base64,${data}` } as const;
    }

    let nextRunId = 0;
    let activeRun: SubtitleRun | undefined;

    function isRunActive(run: SubtitleRun) {
        return activeRun?.id === run.id && !run.controller.signal.aborted;
    }

    function releaseResource(release: () => void | Promise<void>) {
        try {
            const result = release();
            if (result) return result.catch(() => {});
        } catch {
            // Keep releasing the remaining resources and preserve any operation error.
        }
    }

    function releaseProbe(run: SubtitleRun) {
        const probe = run.probe;
        if (!probe) return;
        run.probe = undefined;
        const { video, objectUrl } = probe;
        releaseResource(() => video.pause());
        releaseResource(() => video.removeAttribute("src"));
        releaseResource(() => video.load?.());
        releaseResource(() => video.remove());
        if (objectUrl !== undefined) releaseResource(() => URL.revokeObjectURL(objectUrl));
    }

    function closeAudioContext(run: SubtitleRun) {
        const context = run.audioContext;
        run.audioContext = undefined;
        if (context) releaseResource(() => context.close());
    }

    function cancelReader(run: SubtitleRun) {
        const reader = run.reader;
        run.reader = undefined;
        if (reader) releaseResource(() => reader.cancel());
    }

    function retirePipeline(run: SubtitleRun) {
        run.pipelineRetired = true;
        // The local model still owns its sessions while inference is in flight.
        if (run.inferenceActive) return;
        const transcriber = run.transcriber;
        run.transcriber = undefined;
        if (typeof transcriber?.dispose === "function") return releaseResource(() => transcriber.dispose());
    }

    function cancelRun() {
        const run = activeRun;
        if (!run) return;
        activeRun = undefined;
        running = false;
        run.controller.abort();
        releaseProbe(run);
        closeAudioContext(run);
        cancelReader(run);
        retirePipeline(run);
    }

    onDestroy(cancelRun);

    function clearOutput() {
        outputText = "";
        fileB64 = "";
        vttB64 = "";
    }

    function reset() {
        cancelRun();
        clearOutput();
    }

    async function startRun() {
        reset();
        const run: SubtitleRun = {
            id: ++nextRunId,
            controller: new AbortController(),
            inferenceActive: false,
            pipelineRetired: false,
        };
        activeRun = run;
        running = true;
        outputText = "Loading...\n\n";
        const runMode = mode;

        try {
            const files = await selectFileByDom(mediaExtensions);
            if (!isRunActive(run)) return;
            const file = files?.[0];
            if (!file) {
                outputText = "";
                return;
            }

            if (runMode === "llm") {
                await runLLMMode(run, file);
            } else {
                await runWhisperMode(run, file, runMode === "whisperLocal");
            }
        } catch (error) {
            if (!isRunActive(run)) return;
            clearOutput();
            if (typeof error === "object" && error !== null && "name" in error && error.name === "AbortError") return;
            alertError(error instanceof Error ? error : String(error));
        } finally {
            if (isRunActive(run)) {
                activeRun = undefined;
                running = false;
            }
        }
    }

    async function probeDuration(run: SubtitleRun, source: File | string) {
        const video = document.createElement("video");
        const probe: NonNullable<SubtitleRun["probe"]> = { video };
        run.probe = probe;
        try {
            if (typeof source === "string") {
                video.src = source;
            } else {
                probe.objectUrl = URL.createObjectURL(source);
                video.src = probe.objectUrl;
            }
            video.preload = "metadata";
            video.muted = true;
            await video.play();
            if (!isRunActive(run)) return;
            return video.duration;
        } finally {
            releaseProbe(run);
        }
    }

    async function decodeAudio(run: SubtitleRun, file: File, sampleRate?: number) {
        // decodeAudioData resamples to the context's rate, defaulting to the device rate.
        const context = new AudioContext({ sampleRate });
        run.audioContext = context;
        try {
            const data = await file.arrayBuffer();
            if (!isRunActive(run)) return;
            const audio = await context.decodeAudioData(data);
            if (!isRunActive(run)) return;
            return audio;
        } finally {
            closeAudioContext(run);
        }
    }

    function discardSubtitleResponse(response: requestDataResponse) {
        if (response.type === "streaming") releaseResource(() => response.result.cancel());
    }

    async function readSubtitleResponse(run: SubtitleRun, response: requestDataResponse) {
        if (response.type !== "streaming") {
            throw new Error(response.type === "multiline" ? response.result[0]?.[1] : response.result);
        }

        const reader = response.result.getReader();
        run.reader = reader;
        try {
            while (true) {
                const { done, value } = await reader.read();
                if (!isRunActive(run)) return;
                if (done) {
                    run.reader = undefined;
                    return;
                }
                outputText = value[Object.keys(value)[0]];
            }
        } finally {
            cancelReader(run);
            releaseResource(() => reader.releaseLock());
        }
    }

    async function runLLMMode(run: SubtitleRun, file: File) {
        const media = await readMedia(file);
        if (!isRunActive(run)) return;
        fileB64 = media.base64;

        let time = "";
        let duration: number | undefined;

        if (prompt.includes("{{slot::time}}")) {
            duration = await probeDuration(run, fileB64);
            if (!isRunActive(run)) return;
            time = Number.isFinite(duration) ? `${Math.floor(duration / 60)}:${Math.floor(duration % 60)}` : "unknown";
        }

        const v = await requestChatData(
            {
                formated: [
                    {
                        role: "user",
                        content: risuChatParser(prompt)
                            .replace(/{{slot}}/g, selLang)
                            .replace(/{{slot::time}}/g, time),
                        multimodals: [media],
                    },
                ],
                bias: {},
                tools: [],
                allowConfiguredTools: true,
                useStreaming: true,
            },
            "model",
            run.controller.signal,
        );
        if (!isRunActive(run)) {
            discardSubtitleResponse(v);
            return;
        }
        await readSubtitleResponse(run, v);
        if (!isRunActive(run)) return;

        const extracted = outputText.matchAll(/```(web)?(vtt)?\n(.*?)\n```/gs);

        let latest = "";
        for (const match of extracted) {
            latest = match[3].trim();
        }

        outputText = makeWebVtt(parseLlmCues(latest), duration);
        vttB64 = `data:text/vtt;base64,${Buffer.from(outputText).toString("base64")}`;

        const audio = new Audio(sendSound);
        audio.play().catch(() => {});
    }

    async function runWhisperMode(run: SubtitleRun, file: File, local: boolean) {
        const signal = run.controller.signal;
        let requestFile = file;
        const isVideo = videoExtensions.includes(mediaExtension(file));
        if (isVideo) {
            const duration = await probeDuration(run, file);
            if (!isRunActive(run)) return;
            if (isNaN(duration)) {
                throw new Error("This video does not have a duration");
            }
        }

        if (isVideo && !local) {
            outputText = "Converting video to audio...\n\n";
            const audioBuffer = await decodeAudio(run, file);
            if (!isRunActive(run)) return;

            const lamejs = await import("@breezystack/lamejs");
            if (!isRunActive(run)) return;
            const channels = Math.min(audioBuffer.numberOfChannels, 2);
            const mp3encoder = new lamejs.Mp3Encoder(channels, audioBuffer.sampleRate, 128);
            const enc = new AppendableBuffer();
            const [leftInt16, rightInt16] = Array.from({ length: channels }, (_, index) => {
                const data = audioBuffer.getChannelData(index);
                const samples = new Int16Array(data.length);
                for (let i = 0; i < data.length; i++) samples[i] = data[i] * 0x7fff;
                return samples;
            });

            for (let pointer = 0; pointer < leftInt16.length; pointer += 1152) {
                enc.append(
                    mp3encoder.encodeBuffer(
                        leftInt16.subarray(pointer, pointer + 1152),
                        rightInt16?.subarray(pointer, pointer + 1152),
                    ),
                );
                if (pointer % 115200 === 0) {
                    outputText = `Converting  video to audio... ${((pointer / leftInt16.length) * 100).toFixed(2)}%\n`;
                    await sleepAbortable(1, signal);
                    if (!isRunActive(run)) return;
                }
            }
            enc.append(mp3encoder.flush());

            requestFile = new File([asBuffer(enc.buffer)], "audio.mp3", { type: "audio/mp3" });
            outputText = "Transcribing audio...\n\n";
        }

        if (local) {
            const transcription = await transcribeLocally(run, file);
            if (!isRunActive(run)) return;
            outputText = transcription;
        } else {
            const formData = new FormData();
            formData.append("file", requestFile);
            formData.append("model", "whisper-1");
            formData.append("response_format", "vtt");

            // With the stored OpenAI key, on the server (`auxFetch`).
            const d = await auxFetch("openai-whisper", "https://api.openai.com/v1/audio/transcriptions", {
                method: "POST",
                body: formData,
                signal,
            });
            if (!isRunActive(run)) return;
            if (!d.ok) {
                releaseResource(() => d.body?.cancel());
                throw new Error(`${language.errors.httpError} ${d.status}`);
            }
            const transcription = await d.text();
            if (!isRunActive(run)) return;
            outputText = transcription;
        }

        const v = await requestChatData(
            {
                formated: [
                    {
                        role: "user",
                        content: risuChatParser(prompt)
                            .replace(/{{slot}}/g, selLang)
                            .replace(/{{slot::data}}/g, outputText),
                    },
                ],
                bias: {},
                tools: [],
                allowConfiguredTools: true,
                useStreaming: true,
            },
            "model",
            signal,
        );
        if (!isRunActive(run)) {
            discardSubtitleResponse(v);
            return;
        }
        await readSubtitleResponse(run, v);
        if (!isRunActive(run)) return;

        if (!outputText.trim().endsWith("```")) {
            outputText = outputText.trim() + "\n```";
        }

        const extracted = outputText.matchAll(/```(web)?(vtt)?\n(.*?)\n```/gs);

        let latest = "";
        for (const match of extracted) {
            latest = match[3].trim();
        }

        const media = await readMedia(file);
        if (!isRunActive(run)) return;
        outputText = latest;
        vttB64 = `data:text/vtt;base64,${Buffer.from(outputText).toString("base64")}`;
        fileB64 = media.base64;

        const audio = new Audio(sendSound);
        audio.play().catch(() => {});
    }

    async function transcribeLocally(run: SubtitleRun, file: File) {
        await initTransformers();
        const { pipeline } = await import("@huggingface/transformers");
        if (!isRunActive(run)) return;
        const stats: Record<string, { name: string; status: string; file: string; progress?: number }> = {};
        const device = "gpu" in navigator ? "webgpu" : "wasm";
        let transcription: string;

        try {
            const transcriber = await pipeline(
                "automatic-speech-recognition",
                "onnx-community/whisper-large-v3-turbo_timestamped",
                {
                    device,
                    progress_callback: (progress) => {
                        if (!isRunActive(run) || run.pipelineRetired) return;
                        if ("name" in progress && "file" in progress) {
                            stats[progress.name + progress.file] = progress;
                            outputText = Object.values(stats)
                                .map(
                                    (v) =>
                                        `${v.name}-${v.file}: ${v.status} ${v.progress ? `[${v.progress.toFixed(2)}%]` : ""}`,
                                )
                                .join("\n");
                        }
                    },
                    dtype: "q8",
                },
            );
            run.transcriber = transcriber;
            if (!isRunActive(run)) return;

            // Transformers accepts raw PCM at Whisper's 16 kHz rate without resampling it.
            const audioBuffer = await decodeAudio(run, file, 16_000);
            if (!isRunActive(run)) return;
            const { length, numberOfChannels } = audioBuffer;
            const combined = new Float32Array(length);
            for (let i = 0; i < numberOfChannels; i++) {
                const channel = audioBuffer.getChannelData(i);
                for (let j = 0; j < length; j++) combined[j] += channel[j] / numberOfChannels;
            }

            outputText = "Transcribing... (This may take a while. Do not close the tab.)";
            if (device !== "webgpu") {
                outputText += `\nYour browser or OS do not support WebGPU, so the transcription may be slower.`;
            }
            await sleepAbortable(10, run.controller.signal);
            if (!isRunActive(run)) return;

            run.inferenceActive = true;
            // Let the pipeline merge overlapping windows before it returns cue timestamps.
            const result = await transcriber(combined, {
                return_timestamps: true,
                language: sourceLang,
                chunk_length_s: 30,
                stride_length_s: 5,
            });
            if (!isRunActive(run)) return;
            const { chunks } = Array.isArray(result) ? result[0] : result;

            transcription = makeWebVtt(chunks, audioBuffer.length / audioBuffer.sampleRate);
        } finally {
            run.inferenceActive = false;
            await retirePipeline(run);
        }
        if (!isRunActive(run)) return;
        return transcription;
    }

    type Cue = {
        timestamp: [number | null, number | null];
        text: string;
    };

    function parseLlmCues(transcript: string) {
        const cues: Cue[] = [];
        for (const line of transcript.split("\n")) {
            const match = line.trim().match(/^\[(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)\]\s*(.*)$/);
            if (!match) continue;
            const [, hours = "0", minutes, seconds, text] = match;
            const start = Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds);
            if (Number.isFinite(start)) cues.push({ timestamp: [start, null], text });
        }
        if (!cues.length) throw new Error(language.errors.emptyText);
        return cues;
    }

    function cueTime(ms: number) {
        const hours = Math.floor(ms / 3_600_000);
        const minutes = Math.floor(ms / 60_000) % 60;
        const seconds = Math.floor(ms / 1000) % 60;
        const time = [hours, minutes, seconds].map((v) => String(v).padStart(2, "0")).join(":");
        return `${time}.${String(ms % 1000).padStart(3, "0")}`;
    }

    function makeWebVtt(cues: Cue[], duration?: number) {
        let vtt = "WEBVTT\n\n";
        let previousEnd = 0;
        for (const [i, { timestamp, text }] of cues.entries()) {
            const start = timestamp[0] == null ? previousEnd : Math.max(0, Math.round(timestamp[0] * 1000));
            const endSeconds = timestamp[1] ?? cues[i + 1]?.timestamp[0] ?? duration;
            // A custom prompt may omit the duration probe, and some media report no finite duration.
            const end = Number.isFinite(endSeconds) ? Math.max(start + 1, Math.round(endSeconds * 1000)) : start + 5000;
            vtt += `${cueTime(start)} --> ${cueTime(end)}\n${text}\n\n`;
            previousEnd = end;
        }
        return vtt;
    }

    function webVttToSrt() {
        const srt: string[] = [];
        for (const block of outputText.replace("WEBVTT", "").trim().split("\n\n")) {
            const lines = block.split("\n");
            // A cue identifier may precede the timing line; header, NOTE and STYLE blocks have none.
            const timing = lines.findIndex((line) => line.includes(" --> "));
            if (timing === -1) continue;
            const [start, end] = lines[timing].split(" --> ");
            const text = lines.slice(timing + 1).join("\n");
            srt.push(`${srt.length + 1}\n${start.replace(".", ",")} --> ${end.replace(".", ",")}\n${text}`);
        }
        return srt;
    }

    type WaveOptions = {
        isFloat: boolean;
        numChannels: number;
        sampleRate: number;
    };
</script>

<h2 class="text-4xl text-textcolor my-6 font-black relative">{language.subtitles}</h2>

{#if mode === "whisperLocal"}
    <span class="text-textcolor text-lg mt-4">{language.sourceLanguage}</span>
    <SelectInput bind:value={sourceLang}>
        {#each getLanguageCodes(whisperLanguages) as lang}
            <OptionInput value={lang.code}>{lang.name}</OptionInput>
        {/each}
    </SelectInput>
{/if}

<span class="text-textcolor text-lg mt-4">{language.destinationLanguage}</span>
<TextInput bind:value={selLang} />

<span class="text-textcolor text-lg mt-4">{language.prompt}</span>
<TextAreaInput bind:value={prompt} />

<span class="text-textcolor text-lg mt-4">{language.type}</span>
<SelectInput
    bind:value={mode}
    onchange={(e) => {
        if (mode === "llm") {
            prompt = LLMModePrompt;
        }
        if (mode === "whisper" || mode === "whisperLocal") {
            prompt = WhisperModePrompt;
        }
    }}
>
    <OptionInput value="llm">LLM</OptionInput>
    <OptionInput value="whisper">Whisper</OptionInput>
    <OptionInput value="whisperLocal">Whisper Local</OptionInput>
</SelectInput>

{#if !(modelInfo.flags.includes(LLMFlags.hasAudioInput) && modelInfo.flags.includes(LLMFlags.hasVideoInput)) && mode === "llm"}
    <span class="text-draculared text-lg mt-4">{language.subtitlesWarning1}</span>
{/if}
{#if !(modelInfo.flags.includes(LLMFlags.hasStreaming) && settings.providers.useStreaming)}
    <span class="text-draculared text-lg mt-4">{language.subtitlesWarning2}</span>
{/if}
{#if !("gpu" in navigator) && mode === "whisperLocal"}
    <span class="text-draculared text-lg mt-4">{language.noWebGPU}</span>
{/if}

{#if running}
    <Button className="mt-4" onclick={reset}>{language.cancel}</Button>
{:else if !outputText}
    <Button className="mt-4" onclick={startRun}>{language.run}</Button>
{/if}

{#if vttB64 && fileB64}
    <details class="mt-4">
        <pre>{outputText}</pre>
    </details>
{:else if outputText}
    <pre>{outputText}</pre>
{/if}

{#if vttB64 && fileB64}
    <div class="mt-4">
        {#key vttB64}
            <video controls src={fileB64} class="w-full">
                <track default kind="captions" src={vttB64} srclang="en" />
            </video>
        {/key}
    </div>

    <span class="text-textcolor text-lg mt-4">{language.download}</span>

    <Button className="mt-4" onclick={reset}>{language.reset}</Button>

    <Button
        className="mt-4"
        onclick={async () => {
            const sel = parseInt(await alertSelect(["WebVTT", "SRT"]));
            const a = document.createElement("a");

            // WebVTT
            if (sel === 0) {
                downloadFile("subtitle.vtt", outputText);
                return;
            }

            // SRT
            if (sel === 1) {
                downloadFile("subtitle.srt", webVttToSrt().join("\n\n"));
                return;
            }
        }}
    >
        {language.download}
    </Button>
{/if}
