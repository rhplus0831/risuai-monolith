// The recorder of the dynamic section test device: names every request the fake provider receives, brings both
// provider formats to one list of entries, and cuts the dynamic section out by its place. It judges nothing.
//
// A request carries its origin as one private header, set around the server's two request entries and written by a
// wrapper of the global `fetch`. A cache warm request starts from a timer, outside any origin, so it gets its own
// header from the `fetchImpl` the observer is built with. Both are taken out of the record again.
import { AsyncLocalStorage } from "node:async_hooks";
import { vi } from "vitest";
import * as warmer from "../../llm/claudeObserver.ts";
import { type ProviderRecord, requests, server } from "../promptRunnerHarness.ts";
import type { Entry, Layout, RequestKind, RequestRecord } from "./types.ts";

/** The device cannot trust what it recorded, or a job never ended. Never a finding about the product. */
export class DeviceError extends Error {
    constructor(message: string, detail?: unknown) {
        super(`Device error: ${message}${detail === undefined ? "" : ` ${JSON.stringify(detail).slice(0, 1500)}`}`);
        this.name = "DeviceError";
    }
}

type Origin = { via: "runInJob" | "start"; jobId?: string; source?: string; mode?: string; ooc?: true };
const ORIGIN_HEADER = "x-device-origin";
const WARM_HEADER = "x-device-warm";
const origins = new AsyncLocalStorage<Origin | null>();
let askingOoc = false;
/** Every job that reached a request entry, and those a sequence that ended in a device error left behind. */
const startedJobs = new Set<string>();
const abandonedJobs = new Set<string>();

/** Gives up every job made so far: what they still send belongs to no sequence and is neither answered nor recorded. */
export function abandonJobs(...more: string[]) {
    for (const id of [...startedJobs, ...more]) abandonedJobs.add(id);
}
const originOf = ({ headers }: ProviderRecord): Origin | null => {
    const header = headers[ORIGIN_HEADER];
    return typeof header === "string" ? JSON.parse(header) : null;
};
export const isAbandoned = (record: ProviderRecord) => abandonedJobs.has(originOf(record)?.jobId ?? "");

/** Wraps the current server's two request entries. A restart needs it again. */
export function labelRequests() {
    const llm = server.context.llmRequests;
    const { runInJob, start } = llm;
    llm.runInJob = (spec) => {
        if (spec.jobId) startedJobs.add(spec.jobId);
        const origin: Origin = { via: "runInJob", jobId: spec.jobId, source: spec.source, mode: spec.mode };
        return origins.run(origin, () => runInJob(spec));
    };
    llm.start = (...args) =>
        origins.run({ via: "start", ...(askingOoc ? { ooc: true as const } : {}) }, () => start(...args));
}
/** Runs the driver's own OOC call: `start` serves other routes too, so only this makes a request an OOC answer. */
export async function asOoc<T>(run: () => Promise<T>): Promise<T> {
    askingOoc = true;
    try {
        return await run();
    } finally {
        askingOoc = false;
    }
}
/** Stamps every fetch made inside an origin with it and with the time of the call. */
export function stampFetch() {
    const realFetch = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
        const origin = origins.getStore();
        if (!origin) return realFetch(input, init);
        const headers = new Headers(init?.headers);
        headers.set(ORIGIN_HEADER, JSON.stringify({ ...origin, at: Date.now() }));
        return realFetch(input, { ...init, headers });
    });
}

/** The warm requests on their way: a timer starts them inside an advance, the provider answers after it. */
const warming = new Set<Promise<unknown>>();
export async function settleWarmRequests() {
    while (warming.size) await Promise.all(warming);
}
const createObserver = warmer.createClaudeObserver;
const buildObserver = () =>
    createObserver({
        now: () => Date.now(),
        fetchImpl: (input, init) => {
            const headers = new Headers(init?.headers);
            headers.set(WARM_HEADER, String(Date.now()));
            const answered = origins.run(null, () => fetch(input, { ...init, headers }));
            const settled = answered.then(
                () => {},
                () => {},
            );
            warming.add(settled);
            void settled.then(() => warming.delete(settled));
            return answered;
        },
    });
let observer: warmer.ClaudeObserver | undefined;
/** Drops the registration and the check interval, so the next one starts its own on the current clock. */
export function renewObserver() {
    observer?.dispose();
    observer = buildObserver();
}
/** To be called before the harness boots a server. A server's observer hands on to the one of the sequence. */
export function installObserver() {
    vi.spyOn(warmer, "createClaudeObserver").mockImplementation(() => {
        renewObserver();
        return {
            register: (...args) => observer!.register(...args),
            withdraw: (withdrawal) => observer!.withdraw(withdrawal),
            reset: () => observer!.reset(),
            dispose: () => observer!.dispose(),
        };
    });
}
export const isWarm = (record: ProviderRecord) => record.headers[WARM_HEADER] !== undefined;

const roleOf = (role: string): Entry["role"] =>
    role === "assistant" || role === "char" ? "assistant" : role === "system" ? "system" : "user";
const textOf = (block: any): string => (typeof block?.text === "string" ? block.text : JSON.stringify(block));
/** Every text of a prompt in order; Claude's `system` blocks come first, and each block is an entry. */
export function entriesOf(body: any): Entry[] {
    const flat = (role: string, content: any): Entry[] =>
        (Array.isArray(content) ? content.map(textOf) : content ? [String(content)] : []).map((text: string) => ({
            role: roleOf(role),
            text,
        }));
    return [...flat("system", body.system), ...(body.messages ?? []).flatMap((m: any) => flat(m.role, m.content))];
}
const NAMED_LORE = /^\[Lore(?: \(\d+\))?\]$/m;
/**
 * The section by place: behind the leading entries that carry a text sent in front (`front`: the markers of fixed
 * lore, identities and notes), up to the memory's `Current point:` or the chat's first message. The section's lore
 * block names its entries, which the lorebook card never does: it is the section's even with such a text in it.
 */
export function sectionRange(entries: readonly Entry[], front: ReadonlySet<string>): RequestRecord["section"] {
    const inFront = ({ role, text }: Entry) =>
        role === "system" && !NAMED_LORE.test(text) && [...front].some((marker) => text.includes(marker));
    let from = 0;
    while (from < entries.length && inFront(entries[from])) from += 1;
    let to = from;
    while (to < entries.length && entries[to].role === "system" && !entries[to].text.startsWith("Current point:")) {
        to += 1;
    }
    return to > from ? { from, to } : null;
}

/** How the Claude format carries a system entry that stands behind the first message. */
const SYSTEM_PREFIX = "System: ";
/** The entries with such messages named what they are, so that both formats and a preview read alike. */
export const plainSystem = (entries: Entry[]): Entry[] =>
    entries.map((entry) =>
        entry.role === "user" && entry.text.startsWith(SYSTEM_PREFIX)
            ? { role: "system", text: entry.text.slice(SYSTEM_PREFIX.length) }
            : entry,
    );
const TAGGED = /\((?:step|question) \d+/;
/**
 * The section under the shipped layout, by place: the system entries right before the chat's last message, up to the
 * memory's `Current point:`. That message is the newest one with a tag of the driver, or, on a Continue and on a
 * preview, the reply behind it. A chat always has its greeting in front of the card.
 */
export function shippedRange(entries: readonly Entry[], kind: RequestKind): RequestRecord["section"] {
    const isSystem = (index: number) => entries[index]?.role === "system";
    const tagged = entries.findLastIndex(({ role, text }) => role === "user" && TAGGED.test(text));
    let last = tagged;
    if (["continue", "autoContinue", "preview"].includes(kind)) {
        // A reply that used a tool begins with the tool's result.
        last = tagged + 1;
        while (isSystem(last)) last += 1;
        if (last >= entries.length) last = tagged;
    }
    let from = last;
    while (from > 0 && isSystem(from - 1)) from -= 1;
    let to = from;
    while (to < last && !entries[to].text.startsWith("Current point:")) to += 1;
    return to > from ? { from, to } : null;
}

/** Headers of the transport, which say nothing about the request and differ between runs. */
const TRANSPORT =
    /^(host|connection|content-length|transfer-encoding|accept.*|user-agent|sec-fetch-.*|x-device-.*|content-type)$/;
const CONTINUE = "[Continue the last response]";

/** `jobId`: the job the driver made for the action. A generation of any other job is not the sequence's. */
export type Collecting = { action: number; kind: RequestKind; anchor?: number; fresh?: true; jobId?: string };
const MARKERS = /Mk[0-9a-z]{4}x/g;
/**
 * The records of one sequence. `front` grows with the texts that are sent in front of the section. `own` holds every
 * marker of the sequence: a text with another one is not its own, so nothing about that request can be judged.
 */
export function createRecorder(
    front: ReadonlySet<string>,
    connectionOf: (url: string) => "A" | "B",
    own: ReadonlySet<string>,
    layout: Layout = "front",
) {
    const records: RequestRecord[] = [];
    const jobs = new Set<string>();
    let taken = requests.length;

    const kindOf = (record: ProviderRecord, own: RequestKind, ownJob?: string): RequestKind => {
        if (isWarm(record)) return "warm";
        const origin = originOf(record);
        if (!origin) return "unlabelled";
        const { via, jobId = "", source, mode, ooc } = origin;
        if (via === "start") return ooc ? "ooc" : "unlabelled";
        if (source === "memory" || mode === "memory") return "memoryWriter";
        if (mode === "translate" || source === "translate" || source === "translation") return "translation";
        if (ownJob !== undefined && jobId !== ownJob) {
            throw new DeviceError("a request of a job this sequence did not make", { jobId, ownJob });
        }
        if (!jobs.has(jobId)) {
            jobs.add(jobId);
            return own;
        }
        const last = record.body.messages?.at(-1);
        if (last?.role === "tool" || JSON.stringify(last?.content ?? "").includes('"tool_result"')) {
            return "toolFollowUp";
        }
        return JSON.stringify(last?.content ?? "").includes(CONTINUE) ? "autoContinue" : "retry";
    };
    const add = (record: Omit<RequestRecord, "seq" | "entries" | "section">, prompt: unknown): RequestRecord => {
        const foreign = (JSON.stringify([prompt, record.url, record.headers]).match(MARKERS) ?? []).filter(
            (marker) => !own.has(marker),
        );
        if (foreign.length > 0) {
            throw new DeviceError("a request holds text of another sequence", [record.kind, [...new Set(foreign)]]);
        }
        const shipped = layout === "shipped";
        const entries = shipped ? plainSystem(entriesOf(prompt)) : entriesOf(prompt);
        const section = shipped ? shippedRange(entries, record.kind) : sectionRange(entries, front);
        const made = { ...record, seq: records.length, entries, section };
        records.push(made);
        return made;
    };
    return {
        records,
        /** Takes the requests that arrived since the last call. Returns the ones of the action itself. */
        collect({ action, kind, anchor, fresh, jobId }: Collecting): RequestRecord[] {
            const arrived = requests.slice(taken);
            taken = requests.length;
            const own: RequestRecord[] = [];
            for (const record of arrived) {
                if (isAbandoned(record)) continue;
                const named = kindOf(record, kind, jobId);
                if (named === "unlabelled") {
                    throw new DeviceError("a request without an origin", { url: record.url, headers: record.headers });
                }
                const { [ORIGIN_HEADER]: origin, [WARM_HEADER]: warm } = record.headers;
                const added = add(
                    {
                        action,
                        kind: named,
                        sent: true,
                        at: warm ? Number(warm) : JSON.parse(String(origin)).at,
                        connection: connectionOf(record.url),
                        url: record.url,
                        headers: Object.fromEntries(
                            Object.entries(record.headers)
                                .filter(([name]) => !TRANSPORT.test(name))
                                .map(([name, value]) => [name, String(value)]),
                        ),
                        body: record.body,
                        ...(anchor === undefined || named !== "ooc" ? {} : { anchor }),
                        ...(fresh && named !== "warm" ? { fresh } : {}),
                    },
                    record.body,
                );
                if (!["warm", "memoryWriter", "translation"].includes(named)) own.push(added);
            }
            return own;
        },
        /** A prompt a preview job assembled and nobody sent. */
        assembled(
            record: { action: number; kind: "preview" | "oocPreview"; connection: "A" | "B"; anchor?: number },
            result: { messages: object[] },
            reported: Pick<RequestRecord, "report" | "meter">,
        ): RequestRecord {
            // `memo` is the stored message's random id: it is not part of the prompt.
            const messages = result.messages.map((message) => ({ ...message, memo: undefined }));
            return add(
                {
                    ...record,
                    sent: false,
                    at: Date.now(),
                    url: "",
                    headers: {},
                    body: { messages },
                    ...reported,
                },
                { messages },
            );
        },
    };
}
export type Recorder = ReturnType<typeof createRecorder>;
