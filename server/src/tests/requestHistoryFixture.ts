import { expect } from "vitest";
import type { RequestHistory } from "../data/requestHistory.ts";
import type { ResourceTestClient } from "./testSupport.ts";

export type RequestHistoryBegin = Parameters<RequestHistory["begin"]>[0];

/** A begin with every optional field absent and content on, overridable. */
export function row(id: string, overrides: Partial<RequestHistoryBegin> = {}): RequestHistoryBegin {
    return {
        id,
        jobId: null,
        source: "send",
        mode: "main",
        chaId: null,
        chatId: null,
        messageId: null,
        content: true,
        ...overrides,
    };
}

type Providers = { revision: string; data: Record<string, unknown> };

export async function readProviders(s: ResourceTestClient): Promise<Providers> {
    const res = await s.get("providers", "main");
    expect(res.status).toBe(200);
    return (await res.json()) as Providers;
}

/** Writes the providers record with `patch` over its current data (an `undefined` field is left out). */
export async function setProviders(
    s: ResourceTestClient,
    patch: Record<string, unknown>,
): Promise<Record<string, unknown>> {
    const current = await readProviders(s);
    const res = await s.put("providers", "main", {
        baseRevision: current.revision,
        data: { ...current.data, ...patch },
    });
    expect(res.status, await res.clone().text()).toBe(200);
    return ((await res.json()) as Providers).data;
}

/** Seeds a character and a bound chat, and starts a command job on it. */
export async function createCommandJob(s: ResourceTestClient): Promise<string> {
    const firstId = async (kind: string) =>
        ((await (await s.request(`/api/resources/${kind}/main`)).json()) as { data: { id: string }[] }).data[0].id;
    const bound = {
        presetId: await firstId("presets"),
        modelPresetId: await firstId("modelPresets"),
        personaId: await firstId("personas"),
    };
    const seeded = await s.json("/api/resources/batch", {
        ops: [{ kind: "characters", id: "c", baseRevision: null, data: { chaId: "c", name: "C" } }],
        chats: [
            {
                characterId: "c",
                chatId: "k",
                baseRevision: null,
                ops: [
                    {
                        op: "create",
                        chat: {
                            name: "K",
                            modelPresetId: bound.modelPresetId,
                            promptPresetId: bound.presetId,
                            bindedPersona: bound.personaId,
                            message: [{ role: "user", data: "hi", chatId: "u" }],
                        },
                    },
                ],
            },
        ],
    });
    expect(seeded.status).toBe(200);
    const read = (await (await s.json("/api/resources/read", { chats: [{ characterId: "c", id: "k" }] })).json()) as {
        chats: { revision: string }[];
    };
    const res = await s.json("/api/generations", {
        kind: "command",
        context: {
            characterId: "c",
            chatId: "k",
            ...bound,
            input: "",
            chatRevision: read.chats[0].revision,
        },
        clientId: "tab",
        command: { type: "button", data: "" },
    });
    expect(res.status).toBe(200);
    return ((await res.json()) as { jobId: string }).jobId;
}
