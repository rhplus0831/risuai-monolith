import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, vi } from "vitest";
import type { ChatOp } from "../../../shared/chats.ts";
import type { MessageTranslation } from "../../../shared/database.ts";
import { translationSourceHash } from "../../../shared/translation/hash.ts";
import type { ChangeFeed } from "../data/changeFeed.ts";
import { createKindRegistry, DEFAULT_RESOURCE_KINDS } from "../data/kinds.ts";
import { createResourceStore, type ResourceStore } from "../data/resourceStore.ts";
import { MaintenanceError, type MaintenanceGate } from "../data/snapshots.ts";
import { createGenerationLock } from "../jobs/generationLock.ts";
import type { requestDataResponse } from "../llm/request.ts";
import type { JobRequestSpec } from "../llm/requests.ts";
import type { TokenCountScope } from "../prompt/tokens.ts";
import {
    createTranslationRunner,
    MAX_RUNNING_TRANSLATIONS,
    type TranslateMessageRequest,
    type TranslationFrame,
} from "../translation/runner.ts";
import { deleteChatThroughTrash } from "./chatDeletion.ts";

export const m = (id: string, data = "", role: "user" | "char" = "user") => ({ role, data, chatId: id });
export const group = (chatId: string, baseRevision: string | null, ops: ChatOp[], characterId = "c") => ({
    characterId,
    chatId,
    baseRevision,
    ops,
});
export const tr = (text: string, source: string, extra: Partial<MessageTranslation> = {}): MessageTranslation => ({
    text,
    sourceHash: translationSourceHash(source),
    targetLanguage: "ko",
    translatedAt: 1,
    ...extra,
});

export function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

export function silenceTranslationLogs() {
    beforeAll(() => {
        vi.spyOn(console, "log").mockImplementation(() => {});
    });
    afterAll(() => {
        vi.restoreAllMocks();
    });
}

const kinds = createKindRegistry(DEFAULT_RESOURCE_KINDS);
const MESSAGES = Array.from({ length: MAX_RUNNING_TRANSLATIONS + 2 }, (_, i) => m(`m${i}`, `text ${i}`));
export const CHAT = { name: "K", message: MESSAGES };

export function createTranslationRunnerHarness() {
    let store: ResourceStore;
    let rootDir = "";
    let ids = { presetId: "", modelPresetId: "", personaId: "" };
    /** Every `runInJob` call's spec, in order. */
    const calls: JobRequestSpec[] = [];
    /** Every `tokens.count` call (the history slots), in order. */
    const counts: { text: string; scope: TokenCountScope }[] = [];
    const defaults: {
        gateClosed: boolean;
        answer: (spec: JobRequestSpec) => Promise<requestDataResponse>;
        count: (text: string, scope: TokenCountScope) => Promise<number>;
    } = {
        gateClosed: false,
        answer: async () => ({ type: "success", result: "번역" }),
        count: async (text) => text.length,
    };
    const fake = { ...defaults };
    const gate: MaintenanceGate = {
        get active() {
            return fake.gateClosed;
        },
        assertOpen() {
            if (fake.gateClosed) {
                throw new MaintenanceError();
            }
        },
        enter() {
            gate.assertOpen();
            return () => {};
        },
    };

    const kindOf = (name: string) => kinds.get(name)!;
    const single = (name: string) =>
        store.readRefs([{ kind: kindOf(name), id: "main" }]).items[0] as { revision: string; data: any };
    const patch = (name: string, fields: Record<string, unknown>) => {
        const current = single(name);
        store.applyChanges({
            ops: [
                {
                    kind: kindOf(name),
                    id: "main",
                    baseRevision: current.revision,
                    data: { ...current.data, ...fields },
                },
            ],
        });
    };
    const readChat = (chatId = "k") =>
        store.readRefs([], { chats: [{ characterId: "c", id: chatId }] }).chats[0] as {
            revision: string | null;
            data: { message: { chatId: string; data: string; translation?: MessageTranslation }[] } | null;
        };
    const message = (id: string) => readChat().data!.message.find((entry) => entry.chatId === id)!;
    const chatBatch = (ops: ChatOp[], baseRevision: string | null = readChat().revision) =>
        store.applyChanges({ chats: [group("k", baseRevision, ops)] });
    /** Deletes `k` through the trash, beside a spare active chat that lets it go there. */
    const deleteChat = () => {
        if (readChat("spare").revision === null) {
            store.applyChanges({ chats: [group("spare", null, [{ op: "create", chat: {} as never }])] });
        }
        deleteChatThroughTrash(store, "c", "k");
    };
    const req = (messageId: string, extra: Partial<TranslateMessageRequest> = {}): TranslateMessageRequest => ({
        characterId: "c",
        chatId: "k",
        messageId,
        ...ids,
        force: false,
        ...extra,
    });
    const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
    /** Waits on event-loop turns (not timers, which a test may fake) until `condition` holds. */
    async function until(condition: () => boolean, turns = 2000) {
        for (let i = 0; i < turns; i++) {
            if (condition()) {
                return;
            }
            await tick();
        }
        throw new Error("until: condition not met");
    }
    /** A `runInJob` that stays pending until the test settles it. */
    function pendingAnswers() {
        const pending: ReturnType<typeof deferred<requestDataResponse>>[] = [];
        fake.answer = () => {
            const entry = deferred<requestDataResponse>();
            pending.push(entry);
            return entry.promise;
        };
        return pending;
    }

    /**
     * `feed`: the store publishes its commits there, and the runner its progress unless
     * `publishTranslation` says otherwise.
     */
    function build(
        options: {
            now?: () => number;
            feed?: ChangeFeed;
            publishTranslation?: (frame: TranslationFrame) => void;
        } = {},
    ) {
        const { feed, ...runnerOptions } = options;
        const lock = createGenerationLock();
        store = createResourceStore({ file: ":memory:", kinds, guard: lock, ...(feed ? { feed } : {}) });
        ids = {
            presetId: single("presets").data[0].id,
            modelPresetId: single("modelPresets").data[0].id,
            personaId: single("personas").data[0].id,
        };
        patch("memoryTranslateMedia", { translator: "ko", translatorInputLanguage: "en" });
        store.applyChanges({
            ops: [
                {
                    kind: kindOf("characters"),
                    id: "c",
                    baseRevision: null,
                    data: { chaId: "c", name: "Cara", translatorNote: "keep names" },
                },
            ],
            chats: [group("k", null, [{ op: "create", chat: CHAT as never }])],
        });
        const runner = createTranslationRunner({
            store,
            kinds,
            gate,
            lock,
            llm: {
                runInJob: (spec) => {
                    calls.push(spec);
                    return fake.answer(spec);
                },
            },
            tokens: {
                count: (text, scope) => {
                    counts.push({ text, scope });
                    return fake.count(text, scope);
                },
            },
            rootDir,
            ...(feed ? { publishTranslation: (frame: TranslationFrame) => feed.publish(frame) } : {}),
            ...runnerOptions,
        });
        return { runner, store, lock };
    }

    // A send's hand-off, and the chain behind a run of an older text.
    const target = () => ({ characterId: "c", chatId: "k", ...ids });
    /** Chat `k` auto-translates with the LLM translator on the stored translation; `r1` and `r2` are replies. */
    function enableAutoTranslation() {
        patch("memoryTranslateMedia", { translatorType: "llm", llmTranslationTarget: "message" });
        chatBatch([
            { op: "meta", set: { autoTranslate: true }, unset: [] },
            {
                op: "append",
                messages: [m("r1", "reply one", "char"), m("r2", "reply two", "char")],
                anchor: { end: true },
            },
        ]);
    }
    beforeAll(() => {
        rootDir = mkdtempSync(path.join(os.tmpdir(), "risu-translate-"));
    });
    afterAll(() => {
        rmSync(rootDir, { recursive: true, force: true });
    });
    afterEach(() => {
        vi.useRealTimers();
        Object.assign(fake, defaults);
        calls.length = 0;
        counts.length = 0;
        store?.close();
    });

    return {
        build,
        calls,
        chatBatch,
        counts,
        deleteChat,
        enableAutoTranslation,
        fake,
        kindOf,
        message,
        patch,
        pendingAnswers,
        readChat,
        req,
        single,
        target,
        tick,
        until,
    };
}
