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
