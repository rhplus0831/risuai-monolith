// @vitest-environment happy-dom

// The transcript keeps a whole reply held (`Chat.svelte`'s `held`) through the real chat store and job events: a
// Half Streaming continue keeps showing the reply it extends, and a feed observer holds the row across a remount.
// The end of a streamed reply mounts its row anew, which keeps the streamed text until the final one is prepared.
// A translator that costs money gets only a finished reply, on every device that shows it.

import { flushSync, mount, unmount } from "svelte";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Chat as ChatRecord } from "../../../shared/database.ts";
import { runRegexScripts } from "../../../shared/scripts/regex.ts";
import type { TransformRequest, TransformResponse } from "../../../shared/transform.ts";
import { createTranslatorPreset } from "../../../shared/translatorPresets.ts";

/** The texts that a translator was asked for. */
const asked = vi.hoisted(() => [] as string[]);
vi.mock("src/ts/process/request/request", async () =>
    (await import("src/ts/process/request/tests/requestMock")).createRequestMock({
        requestChatData: vi.fn(async (arg) => {
            asked.push(arg.formated.at(-1)!.content as string);
            return { type: "success" as const, result: "<p>translated</p>" };
        }),
    }),
);
vi.mock("src/ts/alert", async () => (await import("src/ts/tests/alertMock")).createAlertMock());

import { characterList } from "src/ts/storage/characterStore.svelte";
import {
    chatNoticeSeq,
    detachServerJob,
    endServerJob,
    findChat,
    finishIdleChatRefresh,
    heldChatRevision,
    isMessageLocked,
    isMessageStreamed,
    issueChatReadStamp,
    noteRemoteChat,
    noteRemoteStreaming,
    replaceFeedLocks,
    seedChats,
    selectChat,
    streamingEntry,
} from "src/ts/storage/chatStore.svelte";
import { setResourceEpoch } from "src/ts/storage/resourceClient";
import { selectCharacter } from "src/ts/storage/selection.svelte";
import { settings } from "src/ts/storage/settingsViews.svelte";
import { ReloadChatPointer, ReloadGUIPointer, reloadChatKey } from "src/ts/stores.svelte";
import * as globalApi from "src/ts/globalApi.svelte";
import { LLMCacheStorage } from "src/ts/translator/translator";
import * as serverAuth from "src/ts/storage/serverAuth";
import { applyGenerationEvent } from "src/ts/network/generationJobs";
import { installFlatDatabaseWithChats } from "src/ts/storage/tests/installFlatDatabase";
import Chats from "./Chats.svelte";

const epoch = "00000000-0000-0000-0000-000000000000";
const revision = (n: number) => `${epoch}:1:${n}`;
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const mounted: ReturnType<typeof mount>[] = [];
let counter = 0;
let ref: { chaId: string; chatId: string };
let stored: ChatRecord;
let storedVersion: number;
let requests: TransformRequest[];
/** While set, the display transform's answers wait for it. */
let answers: Promise<void> | undefined;

// Only the transport runs this script, against its detached stored transcript. The real browser
// CBS pre-pass and markdown parser cannot manufacture the history suffix asserted below.
function serverDisplay(body: TransformRequest): TransformResponse {
    // A remounted history row can send a digest in place of its source text.
    const cached = body.targets.filter((target) => target.source === undefined);
    const fresh = body.targets.filter((target) => target.source !== undefined);
    return {
        same: cached.map(({ id, knownKey }) => ({ id, key: knownKey! })),
        results: fresh.map((target) => ({
            id: target.id,
            ok: true,
            text: runRegexScripts(
                target.source,
                [
                    {
                        in: "\\[(?:stored|saved) history\\]",
                        out: "@@repeat_back end",
                        type: "editdisplay",
                        comment: "stored history",
                    },
                ],
                {
                    mode: "editdisplay",
                    chatID: target.chatIndex,
                    parse: (text) => text,
                    applyEffect() {},
                    repeatBackSource: () => {
                        const role = stored.message[target.chatIndex].role;
                        return (
                            stored.message.slice(0, target.chatIndex).findLast((message) => message.role === role) ??
                            stored.message[0]
                        ).data;
                    },
                },
            ),
            emotions: [],
            key: `${storedVersion}/${target.messageId}/${target.source}`,
            cached: false,
        })),
    };
}

async function settle(ms = 0) {
    flushSync();
    await vi.advanceTimersByTimeAsync(ms);
    flushSync();
    await vi.advanceTimersByTimeAsync(0);
    flushSync();
}

// Two controlled frames allow the settled-chat drain and the resulting transform batch to run.
async function drain() {
    await settle(16);
    await settle(16);
    await settle();
}

const targets = (id = "row") =>
    requests.flatMap((request) => request.targets).filter((target) => target.messageId === id);

beforeEach(() => {
    setResourceEpoch(epoch);
    vi.useFakeTimers();
    // Both transform batching and settle draining use their fake 16 ms fallback; no real frames race them.
    vi.spyOn(globalThis, "requestAnimationFrame").mockReturnValue(0);
    ref = { chaId: `owner-${++counter}`, chatId: `chat-${counter}` };
    storedVersion = 1;
    stored = {
        id: ref.chatId,
        name: "Chat",
        note: "",
        localLore: [],
        message: [
            { role: "char", chatId: "history", data: "[stored history]" },
            { role: "char", chatId: "row", data: "[row]" },
        ],
    };
    installFlatDatabaseWithChats({
        characters: [
            {
                chaId: ref.chaId,
                type: "character",
                name: "Owner",
                image: "",
                firstMessage: "Hello",
                alternateGreetings: [],
                customscript: [],
                triggerscript: [],
                emotionImages: [],
                additionalAssets: [],
                chats: [clone(stored)],
            },
        ],
        personas: [{ id: "persona", name: "User", personaPrompt: "", icon: "" }],
        botPresets: [{ id: "preset", name: "Preset" }],
        translator: "",
        translatorPresets: [createTranslatorPreset("Translate", { id: "translate", prompt: "{{slot::content}}" })],
        translatorPresetId: "translate",
        useStreaming: false,
        halfStreaming: true,
        streamingDisplayOptimizationMode: "off",
        theme: "standard",
        zoomsize: 100,
        lineHeight: 1.25,
        iconsize: 100,
        clickToEdit: false,
        enableBlockPartialEdit: false,
        enableDragPartialEdit: false,
    });
    seedChats(
        [{ characterId: ref.chaId, id: ref.chatId, revision: revision(1) }],
        [{ characterId: ref.chaId, revision: revision(1), ids: [ref.chatId] }],
    );
    selectChat(ref.chaId, ref.chatId);
    selectCharacter(ref.chaId);
    requests = [];
    asked.length = 0;
    answers = undefined;
    // Rows have a height, as in a browser.
    vi.stubGlobal(
        "ResizeObserver",
        class {
            constructor(private callback: (entries: object[]) => void) {}
            observe(target: Element) {
                queueMicrotask(() => this.callback([{ target, borderBoxSize: [{ blockSize: 100 }] }]));
            }
            unobserve() {}
            disconnect() {}
        },
    );
    vi.spyOn(serverAuth, "authFetch").mockImplementation(async (path, init) => {
        expect(path).toBe("/api/transform");
        const body = JSON.parse(init!.body as string) as TransformRequest;
        expect(body.mode).toBe("editdisplay");
        requests.push(body);
        await answers;
        return Response.json(serverDisplay(body));
    });
});

afterEach(async () => {
    for (const instance of mounted.splice(0)) await unmount(instance);
    endServerJob("continue-job");
    replaceFeedLocks([]);
    document.body.replaceChildren();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.clearAllTimers();
    vi.useRealTimers();
});

function renderTranscript() {
    const scroller = document.createElement("div");
    document.body.append(scroller);
    const instance = mount(Chats, {
        target: scroller,
        props: {
            get messages() {
                return findChat(ref)!.message;
            },
            currentCharacter: characterList()[0],
            currentUsername: "User",
            userIcon: "",
            onReroll: () => {},
            unReroll: () => {},
            loadPages: 6,
        },
    });
    mounted.push(instance);
    flushSync();
    const body = (id = "row") => scroller.querySelector(`[data-chat-id="${id}"] .chattext`);
    return {
        body,
        row: (id = "row") => scroller.querySelector(`[data-chat-id="${id}"]`)!.closest(".chat-message-container")!,
        text: (id?: string) => body(id)?.textContent?.trim(),
        spinner: () => !!body()?.querySelector('[style*="animation: spin"]'),
        remove: async () => {
            mounted.splice(mounted.indexOf(instance), 1);
            await unmount(instance);
            scroller.remove();
        },
    };
}

it("keeps a Half Streaming continue's previous reply in the same body until its transformed final row", async () => {
    const transcript = renderTranscript();
    await settle(1200); // Let the normal opening reveal finish before the reader starts Continue.
    const previousBody = transcript.body();
    expect(previousBody?.closest(".chat-row-pending")).toBeNull();
    const previousText = transcript.text();
    expect(previousText).toBe("[row][stored history]");

    const jobId = "continue-job";
    const generationId = `continue-${counter}`;
    const dispatch = (event: Parameters<typeof applyGenerationEvent>[2]) => applyGenerationEvent(jobId, ref, event);
    const lock = [{ messageId: "row", generationId, seq: 0 }];
    storedVersion = 2;
    dispatch({
        type: "chatPatch",
        epoch,
        characterId: ref.chaId,
        id: ref.chatId,
        baseRevision: revision(1),
        revision: revision(2),
        count: 2,
        streaming: lock,
    });
    await drain();
    expect(transcript.text()).toBe(previousText);
    expect(transcript.body()).toBe(previousBody);
    expect(isMessageLocked(ref, "row")).toBe(true);
    expect(streamingEntry(ref)).toBeNull();

    // The server sends accepted with the unchanged prefix, before assembling/requesting the reply.
    dispatch({ type: "accepted", epoch, jobId, messageId: "row", generationId, revision: revision(2), text: "[row]" });
    await drain();
    expect(isMessageLocked(ref, "row")).toBe(true);
    expect(isMessageStreamed(ref, "row")).toBe(false);
    expect(streamingEntry(ref)?.messageId).toBe("row");
    expect(transcript.body()).toBe(previousBody);
    expect(transcript.text()).toBe(previousText);
    expect(transcript.spinner()).toBe(false);

    const tail = (version: number, data: string, streaming: typeof lock) => {
        storedVersion = version;
        stored.message[1].data = data;
        dispatch({
            type: "chatPatch",
            epoch,
            characterId: ref.chaId,
            id: ref.chatId,
            baseRevision: revision(version - 1),
            revision: revision(version),
            count: 2,
            messages: [{ after: "history", message: clone(stored.message[1]) }],
            streaming,
        });
    };
    tail(3, "raw continuation", lock);
    await drain();
    expect(findChat(ref)!.message[1].data).toBe("raw continuation");
    expect(transcript.body()).toBe(previousBody);
    expect(transcript.text()).toBe(previousText);
    expect(targets().map((target) => target.source)).toEqual(["[row]"]);
    tail(4, "processed continuation", []);
    await drain();
    expect(isMessageLocked(ref, "row")).toBe(false);
    expect(transcript.text()).toBe("processed continuation[stored history]");
    expect(targets().map((target) => target.source)).toEqual(["[row]", "processed continuation"]);
});

it("holds an observer's whole reply across a hello and a remount and transforms its final feed row", async () => {
    const generationId = `observer-${counter}`;
    const lock = [{ messageId: "row", generationId, seq: 0 }];
    const update = (data: string, streaming: typeof lock) => {
        const baseRevision = revision(storedVersion);
        storedVersion += 1;
        stored.message[1].data = data;
        expect(
            noteRemoteChat(ref, revision(storedVersion), {
                baseRevision,
                count: 2,
                messages: [{ after: "history", message: clone(stored.message[1]) }],
            }),
        ).toBe("ignored");
        noteRemoteStreaming([{ characterId: ref.chaId, id: ref.chatId, streaming }]);
    };

    update("raw observer reply", lock);
    const first = renderTranscript();
    await drain();
    const history = first.text("history");
    expect(history).toBeTruthy();
    expect(first.spinner()).toBe(true);
    expect(targets()).toHaveLength(0);
    expect(streamingEntry(ref)).toBeNull();

    await first.remove();
    replaceFeedLocks([{ characterId: ref.chaId, id: ref.chatId, revision: revision(storedVersion), streaming: lock }]);
    const second = renderTranscript();
    await drain();
    expect(second.text("history")).toBe(history);
    expect(second.spinner()).toBe(true);
    expect(targets()).toHaveLength(0);

    update("processed observer reply", []);
    await drain();
    expect(second.spinner()).toBe(false);
    expect(second.text()).toBe("processed observer reply[stored history]");
    expect(targets().map((target) => target.source)).toEqual(["processed observer reply"]);
});

it.each(["off", "balanced", "strong"] as const)(
    "keeps a streamed reply (%s) until its transformed final row, which is that of a new mount",
    async (mode) => {
        settings.ui.streamingDisplayOptimizationMode = mode;
        const transcript = renderTranscript();
        await settle(1200);

        const jobId = "continue-job";
        const generationId = `stream-${counter}`;
        const dispatch = (event: Parameters<typeof applyGenerationEvent>[2]) => applyGenerationEvent(jobId, ref, event);
        const patch = (data: string, streaming: { messageId: string; generationId: string; seq: number }[]) => {
            stored.message[2] = { role: "char", chatId: "reply", data };
            storedVersion += 1;
            dispatch({
                type: "chatPatch",
                epoch,
                characterId: ref.chaId,
                id: ref.chatId,
                baseRevision: revision(storedVersion - 1),
                revision: revision(storedVersion),
                count: 3,
                messages: [{ after: "row", message: clone(stored.message[2]) }],
                streaming,
            });
        };
        const target = { messageId: "reply", generationId };
        patch("", [{ ...target, seq: 0 }]);
        dispatch({ type: "accepted", epoch, jobId, ...target, revision: revision(2), text: "" });
        let streamed = "";
        for (const [base, text] of ["She *looks*", " up.\n\n1 < 2", " & so on"].entries()) {
            dispatch({ type: "chunk", epoch, ...target, base, keep: streamed.length, text, seq: base + 1 });
            streamed += text;
            await settle(250); // The frame that shows the chunk.
        }
        const shown = transcript.text("reply");
        expect(shown).toContain(mode === "strong" ? streamed : "1 < 2 & so on");

        let answer: () => void;
        answers = new Promise((resolve) => (answer = resolve));
        stored.message[1].data = "[saved history]"; // The display script adds it to the reply.
        // The second one comes before the first has been transformed.
        for (const final of [streamed, `${streamed}.`]) {
            patch(final, []);
            await drain();
            expect(isMessageLocked(ref, "reply")).toBe(false);
            expect(targets("reply").at(-1)!.source).toContain(final.slice(-5));
            expect(transcript.text("reply")).toBe(shown);
        }

        answer!();
        await drain();
        expect(transcript.text("reply")).toMatch(/^She looks up\.\s+1 < 2 & so on\.\[saved history\]$/);
        // A body made anew later does not go back to the streamed text.
        ReloadGUIPointer.update((pointer) => pointer + 1);
        flushSync();
        expect(transcript.text("reply")).not.toBe(shown);
        await drain();
        const standing = transcript.row("reply").innerHTML;
        await transcript.remove();
        const anew = renderTranscript();
        await settle(1200);
        expect(standing).toBe(anew.row("reply").innerHTML);
    },
);

/** A device that only watches the reply `row`: the server's writes reach it as change frames or by a read. */
function watchReply() {
    const lock = (seq: number) => [{ messageId: "row", generationId: `observed-${counter}`, seq }];
    const announce = (streaming: ReturnType<typeof lock>) =>
        noteRemoteStreaming([{ characterId: ref.chaId, id: ref.chatId, streaming }]);
    const write = (data: string) => {
        const baseRevision = revision(storedVersion);
        storedVersion += 1;
        stored.message[1].data = data;
        return { baseRevision, count: 2, messages: [{ after: "history", message: clone(stored.message[1]) }] };
    };
    const note = (patch?: ReturnType<typeof write>) => noteRemoteChat(ref, revision(storedVersion), patch);
    const read = () => {
        const data = { characterId: ref.chaId, id: ref.chatId, revision: revision(storedVersion), data: clone(stored) };
        const readStamp = issueChatReadStamp();
        finishIdleChatRefresh({ ...data, streaming: [], readStamp }, chatNoticeSeq(ref), heldChatRevision(ref));
    };
    return {
        write,
        read,
        part: async (data: string, seq: number) => {
            note(write(data));
            announce(lock(seq));
            await settle(500);
        },
        // The ways in which the last text can come.
        ends: {
            "with the end of the generation": async (data: string) => {
                note(write(data));
                announce([]);
            },
            "after the end of the generation": async (data: string) => {
                write(data);
                note();
                announce([]);
                await settle(500);
                read();
            },
            "after a lost connection": async (data: string) => {
                const patch = write(data);
                replaceFeedLocks([]);
                await settle(500);
                note(patch);
            },
        },
    };
}
const ends = ["with the end of the generation", "after the end of the generation", "after a lost connection"] as const;

it.each(ends)("keeps an observer's streamed reply until its final row, which comes %s, is transformed", async (end) => {
    const transcript = renderTranscript();
    await settle(1200);
    const reply = watchReply();
    await reply.part("The first part", 1);
    expect(transcript.text()).toBe("The first part");

    let answer: () => void;
    answers = new Promise((resolve) => (answer = resolve));
    await reply.ends[end]("The first part and the end");
    await drain();
    expect(isMessageLocked(ref, "row")).toBe(false);
    expect(targets().at(-1)!.source).toBe("The first part and the end");
    expect(transcript.text()).toBe("The first part");
    answer!();
    await drain();
    expect(transcript.text()).toBe("The first part and the end[stored history]");
});

it("keeps the text of a whole reply that is held when its row is reloaded", async () => {
    const transcript = renderTranscript();
    await settle(1200);
    noteRemoteStreaming([
        { characterId: ref.chaId, id: ref.chatId, streaming: [{ messageId: "row", generationId: "held", seq: 0 }] },
    ]);
    await settle(16);
    const body = transcript.body();
    ReloadChatPointer.set({ [reloadChatKey("row", 1)]: 1 });
    await drain();
    expect(transcript.body()).not.toBe(body);
    expect(transcript.text()).toBe("[row][stored history]");
});

/** The chat shows its translations by itself, made in this browser from the rendered text. */
function translateRendered(translatorType: "llm" | "google") {
    settings.memoryTranslateMedia.translator = "ko";
    settings.memoryTranslateMedia.translatorType = translatorType;
    settings.memoryTranslateMedia.llmTranslationTarget = "rendered";
    (findChat(ref) as ChatRecord).autoTranslate = stored.autoTranslate = true;
    const cache = new Map<string, unknown>();
    vi.spyOn(LLMCacheStorage, "getItem").mockImplementation(async (key) => (cache.get(key) ?? null) as never);
    vi.spyOn(LLMCacheStorage, "setItem").mockImplementation(async (key, value) => {
        cache.set(key, value);
        return value;
    });
    vi.spyOn(globalApi, "globalFetch").mockImplementation(async (url) => {
        asked.push(decodeURIComponent(url.split("&q=")[1]));
        const data = new TextEncoder().encode(JSON.stringify([[["translated"]]]));
        return { ok: true, status: 200, data, headers: {} };
    });
}

it.each(ends)("has a paid translator translate a watched reply once, when its last text has come %s", async (end) => {
    translateRendered("llm");
    const transcript = renderTranscript();
    await settle(1200);
    const button = () => transcript.row().querySelector(".button-icon-translate");
    expect(transcript.text()).toBe("translated");
    expect(button()).not.toBeNull();
    asked.length = 0;

    // A continue: the translation of the text it extends stays until the first new text.
    const reply = watchReply();
    for (const [seq, part] of ["[row]", "[row] goes on", "[row] goes on and on"].entries()) {
        await reply.part(part, seq);
        expect(transcript.text()).toBe(seq ? part : "translated");
        expect(button()).toBeNull();
    }
    const ending = reply.ends[end]("[row] goes on and the end");
    await settle(400);
    expect(asked).toEqual(end === ends[0] ? [expect.stringContaining("and the end")] : []);
    await settle(400);
    await ending;
    await settle(500);
    expect(asked).toEqual([expect.stringContaining("and the end")]);
    expect(transcript.text()).toBe("translated");
    expect(button()).not.toBeNull();
});

it("has a paid translator translate a stopped reply that a watching device already shows", async () => {
    translateRendered("llm");
    const transcript = renderTranscript();
    await settle(1200);
    asked.length = 0;
    await watchReply().part("The first part", 1);
    expect(asked).toEqual([]);
    noteRemoteStreaming([{ characterId: ref.chaId, id: ref.chatId, streaming: [] }]);
    await settle(500);
    expect(asked).toEqual([expect.stringContaining("The first part")]);
    expect(transcript.text()).toBe("translated");
});

it("has a paid translator wait for the last text on the device that asked for the reply and lost its line", async () => {
    translateRendered("llm");
    const transcript = renderTranscript();
    await settle(1200);
    asked.length = 0;
    const target = { messageId: "row", generationId: `lost-${counter}` };
    const dispatch = (event: Parameters<typeof applyGenerationEvent>[2]) =>
        applyGenerationEvent("continue-job", ref, event);
    dispatch({ type: "accepted", epoch, jobId: "continue-job", ...target, revision: revision(1), text: "[row]" });
    dispatch({ type: "chunk", epoch, ...target, base: 0, keep: 5, text: " goes on", seq: 1 });
    await settle(500);
    expect(transcript.text()).toBe("[row] goes on");

    const reply = watchReply();
    detachServerJob("continue-job");
    await settle(500);
    expect(asked).toEqual([]);
    reply.write("[row] goes on to its end");
    reply.read();
    await settle(500);
    expect(asked).toEqual([expect.stringContaining("goes on to its end")]);
    expect(transcript.text()).toBe("translated");
});

it("has a free translator translate the parts of a watched reply as they come", async () => {
    translateRendered("google");
    const transcript = renderTranscript();
    await settle(1200);
    asked.length = 0;
    await watchReply().part("The first part", 1);
    expect(asked).toEqual(["The first part"]);
    expect(transcript.text()).toBe("translated");
    expect(transcript.row().querySelector(".button-icon-translate")).not.toBeNull();
});

it("leaves a watched reply to the rules of the translation that is stored on the message", async () => {
    translateRendered("llm");
    settings.memoryTranslateMedia.llmTranslationTarget = "message";
    const transcript = renderTranscript();
    await settle(1200);
    await watchReply().part("The first part", 1);
    expect(transcript.row().querySelector(".button-icon-translate")).toMatchObject({ disabled: true });
    expect(asked).toEqual([]);
});
