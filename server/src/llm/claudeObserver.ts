/**
 * Warms only observed Claude cache hits or writes. One registration owns at most five calls, without retries or
 * overlapping requests. Default cache entries warm every 4.5 minutes; exclusively one-hour entries every 55 minutes.
 * Replacing or forgetting a registration aborts its in-flight request and drops its body and credentials.
 * The server keeps one observer for all tabs; warming requests stay outside generation logs.
 */
export type ClaudeObserver = ReturnType<typeof createClaudeObserver>;

const CHECK_INTERVAL_MS = 20_000;
const WARM_AFTER_MS = 4.5 * 60 * 1000;
const WARM_ONE_HOUR_AFTER_MS = 55 * 60 * 1000;

/** Collects cache markers in the Messages fields that can contain cached blocks. */
export function getClaudeCacheControls(body: any): { ttl?: unknown }[] {
    const controls: { ttl?: unknown }[] = [];
    const visit = (value: unknown) => {
        if (!value || typeof value !== "object") return;
        for (const [key, child] of Object.entries(value)) {
            if (key === "cache_control" && child && typeof child === "object") {
                controls.push(child);
            } else {
                visit(child);
            }
        }
    };
    visit(body?.system);
    visit(body?.messages);
    visit(body?.tools);
    return controls;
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
        register(arg: { url: string; body: any; headers: { [key: string]: string } }) {
            if (disposed) return;
            forget();
            const cloned = structuredClone(arg.body);
            const controls = getClaudeCacheControls(cloned);
            if (
                cloned?.thinking?.type === "enabled" ||
                cloned?.thinking?.type === "adaptive" ||
                controls.length === 0
            ) {
                return;
            }
            warmAfterMs = controls.every((control) => control.ttl === "1h") ? WARM_ONE_HOUR_AFTER_MS : WARM_AFTER_MS;
            lastLoad = now();
            payload = cloned;
            payload.max_tokens = 10;
            payload.stream = false;
            headers = { ...arg.headers };
            url = arg.url;
            if (!timer) {
                timer = setInterval(tick, CHECK_INTERVAL_MS);
                timer.unref?.();
            }
        },
        /** Maintenance replaced the settings: the old request (and its key) is not warmed again. */
        reset() {
            forget();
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
