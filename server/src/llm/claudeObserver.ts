import { concerns, type RequestBasis, type Withdrawal } from "../data/withdrawals.ts";

/**
 * Warms only observed Claude cache hits or writes. One registration owns at most five calls, without retries or
 * overlapping requests. Default cache entries warm every 4.5 minutes; exclusively one-hour entries every 55 minutes.
 * Replacing or forgetting a registration aborts its in-flight request and drops its body and credentials.
 * A registration also ends with the first change that may take back something it sends: `withdraw`, called for each
 * notice of the store (`server/src/data/withdrawals.ts`).
 * The server keeps one observer for all tabs; warming requests stay outside generation logs.
 */
export type ClaudeObserver = ReturnType<typeof createClaudeObserver>;

const CHECK_INTERVAL_MS = 20_000;
const WARM_AFTER_MS = 4.5 * 60 * 1000;
const WARM_ONE_HOUR_AFTER_MS = 55 * 60 * 1000;

const hasCacheControl = (value: any): boolean =>
    !!value?.cache_control && typeof value.cache_control === "object" && !Array.isArray(value.cache_control);

type CacheSlot = { holder: any; section: "tools" | "system" | "messages"; index: number; blockIndex?: number };

/** Prefix order, without descending into tool schemas or tool_result content. */
function cacheSlots(body: any, includeSystem = true): CacheSlot[] {
    const slots: CacheSlot[] = [];
    for (const section of ["tools", "system", "messages"] as const) {
        if (section === "system" && !includeSystem) continue;
        const entries = body?.[section];
        if (!Array.isArray(entries)) continue;
        entries.forEach((entry, index) => {
            if (section === "messages") {
                if (!Array.isArray(entry?.content)) return;
                entry.content.forEach((block: any, blockIndex: number) => {
                    // Thinking blocks are signed provider output, not writable cache slots.
                    if (block?.type === "thinking" || block?.type === "redacted_thinking") return;
                    if (hasCacheControl(block)) slots.push({ holder: block, section, index, blockIndex });
                });
            } else if (hasCacheControl(entry)) {
                slots.push({ holder: entry, section, index });
            }
        });
    }
    return slots;
}

/** Collects explicit block markers and the optional request-wide cache setting. */
export function getClaudeCacheControls(body: any): { ttl?: unknown }[] {
    return [
        ...(hasCacheControl(body) ? [body.cache_control] : []),
        ...cacheSlots(body).map(({ holder }) => holder.cache_control),
    ];
}

/** The markers that give way first. A request body cannot say so, so they are known by their own objects. */
const yielding = new WeakSet<object>();

/**
 * Names `control` as a marker `limitCacheControls` deletes before any other, and returns it. An adapter calls
 * it for an entry with `cacheYield`, and the fact stays with the object wherever the request body carries it.
 */
export function yieldingCacheControl<T extends object>(control: T): T {
    yielding.add(control);
    return control;
}

/**
 * Keep the stable prefix and newest boundaries within the provider's four-marker budget. Markers named to
 * `yieldingCacheControl` go first, the last of them before the others, and only as many as the budget asks.
 */
export function limitCacheControls(body: any, includeSystem = true): void {
    const slots = cacheSlots(body, includeSystem);
    const budget = hasCacheControl(body) ? 3 : 4;
    for (let index = slots.length - 1; index >= 0 && slots.length > budget; index -= 1) {
        const { holder } = slots[index];
        if (yielding.has(holder.cache_control)) {
            delete holder.cache_control;
            slots.splice(index, 1);
        }
    }
    if (slots.length <= budget) return;
    for (const { holder } of slots.slice(1, slots.length - (budget - 1))) {
        delete holder.cache_control;
    }
}

/** Shorten only shapes whose cached prefix can end in a valid Messages request. */
function truncateWarmPayload(body: any): void {
    const last = cacheSlots(body).at(-1);
    if (!last) return;
    const continuation = () => [{ role: "user", content: [{ type: "text", text: "Continue." }] }];
    if (last.section === "tools") {
        const tools = body.tools.slice(0, last.index + 1);
        if (body.tool_choice?.type === "tool" && !tools.some((tool: any) => tool?.name === body.tool_choice.name)) {
            return;
        }
        body.tools = tools;
        delete body.system;
        body.messages = continuation();
    } else if (last.section === "system") {
        if (last.holder.type !== "text") return;
        body.system = body.system.slice(0, last.index + 1);
        body.messages = continuation();
    } else {
        const message = body.messages[last.index];
        const blockIndex = last.blockIndex!;
        if (message.role === "user") {
            if (!["text", "image", "tool_result"].includes(last.holder.type)) return;
            // All results of the preceding assistant's tool calls must remain paired, even after the marker.
            const lastResult = message.content.findLastIndex((block: any) => block?.type === "tool_result");
            message.content = message.content.slice(0, Math.max(blockIndex, lastResult) + 1);
            body.messages = body.messages.slice(0, last.index + 1);
        } else if (message.role === "assistant" && ["text", "image"].includes(last.holder.type)) {
            // A retained tool_use needs its result; a text continuation alone cannot complete it.
            const content = message.content.slice(0, blockIndex + 1);
            if (content.some((block: any) => block?.type === "tool_use")) return;
            message.content = content;
            body.messages = [...body.messages.slice(0, last.index + 1), ...continuation()];
        }
    }
}

export function createClaudeObserver(options: { fetchImpl?: typeof fetch; now?: () => number } = {}) {
    const fetchImpl = options.fetchImpl ?? fetch;
    const now = options.now ?? Date.now;
    let timer: ReturnType<typeof setInterval> | undefined;
    let controller = new AbortController();
    let disposed = false;
    let inFlight = false;
    let lastLoad = 0;
    let warmAfterMs = WARM_AFTER_MS;
    let requestTimes = 0;
    let payload: any = null;
    let headers: { [key: string]: string } = {};
    let url = "";
    let basis: RequestBasis | null = null;

    /** Forgets the registered request (its body and credentials) and stops every warming attempt. */
    const forget = () => {
        controller.abort();
        controller = new AbortController();
        inFlight = false;
        payload = null;
        headers = {};
        url = "";
        requestTimes = 0;
    };

    const fetchIt = async (
        owner: AbortController,
        target: { url: string; body: string; headers: { [key: string]: string } },
    ): Promise<void> => {
        let res: Response | undefined;
        try {
            res = await fetchImpl(target.url, {
                body: target.body,
                headers: { "Content-Type": "application/json", ...target.headers },
                method: "POST",
                signal: owner.signal,
            });
            if (owner.signal.aborted || owner !== controller || disposed) return;
            if (!res.ok) {
                forget();
                return;
            }
            const data = (await res.json()) as { usage?: { cache_read_input_tokens?: unknown } } | null;
            const readTokens = data?.usage?.cache_read_input_tokens;
            if (!(typeof readTokens === "number" && readTokens > 0) && owner === controller) {
                forget();
            }
        } catch {
            // A failed or unproductive warm ends this registration; it never retries.
            if (owner === controller) forget();
        } finally {
            if (res?.body && !res.bodyUsed) await res.body.cancel().catch(() => {});
            if (owner === controller) inFlight = false;
        }
    };

    const tick = () => {
        if (!payload || inFlight || requestTimes >= 5 || lastLoad > now() - warmAfterMs) return;
        inFlight = true;
        lastLoad = now();
        requestTimes += 1;
        void fetchIt(controller, { url, body: JSON.stringify(payload), headers });
    };

    return {
        /** `standsOn`: the chat the request belongs to. A request of no chat ends with any withdrawal. */
        register(
            arg: { url: string; body: any; headers: { [key: string]: string } },
            standsOn: RequestBasis | null = null,
        ) {
            if (disposed) return;
            forget();
            const cloned = structuredClone(arg.body);
            if (
                cloned?.thinking?.type === "enabled" ||
                cloned?.thinking?.type === "adaptive" ||
                getClaudeCacheControls(cloned).length === 0
            ) {
                return;
            }
            truncateWarmPayload(cloned);
            const controls = getClaudeCacheControls(cloned);
            warmAfterMs = controls.every((control) => control.ttl === "1h") ? WARM_ONE_HOUR_AFTER_MS : WARM_AFTER_MS;
            lastLoad = now();
            payload = cloned;
            payload.max_tokens = 10;
            payload.stream = false;
            headers = { ...arg.headers };
            url = arg.url;
            basis = standsOn;
            if (!timer) {
                timer = setInterval(tick, CHECK_INTERVAL_MS);
                timer.unref?.();
            }
        },
        /** Maintenance replaced the settings: the old request (and its key) is not warmed again. */
        reset() {
            forget();
        },
        /** Something was taken back: a request that may carry it is not warmed again. */
        withdraw(withdrawal: Withdrawal) {
            if (payload && concerns(withdrawal, basis)) forget();
        },
        /** Stops for good: later registrations are ignored. */
        dispose() {
            disposed = true;
            clearInterval(timer);
            timer = undefined;
            forget();
        },
    };
}
