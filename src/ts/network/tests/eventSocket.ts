import { vi } from "vitest";

/** A controllable browser socket for live-update tests. */
export class FakeSocket {
    static instances: FakeSocket[] = [];
    static readonly OPEN = 1;
    readonly url: string;
    readyState = 0;
    readonly sent: string[] = [];
    closed = false;
    /** A socket whose `close()` fires no `close` event (a dead link: the event comes late, or never). */
    silent = false;
    private listeners = new Map<string, ((event: any) => void)[]>();
    constructor(url: string) {
        this.url = url;
        FakeSocket.instances.push(this);
    }
    addEventListener(type: string, listener: (event: any) => void) {
        this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
    }
    open() {
        this.readyState = FakeSocket.OPEN;
        this.emit("open", {});
    }
    send(text: string) {
        this.sent.push(text);
    }
    close() {
        if (this.closed) {
            return;
        }
        this.closed = true;
        this.readyState = 3;
        if (!this.silent) {
            this.emit("close", {});
        }
    }
    emit(type: string, event: any) {
        for (const listener of this.listeners.get(type) ?? []) {
            listener(event);
        }
    }
    frame(value: unknown) {
        this.emit("message", { data: typeof value === "string" ? value : JSON.stringify(value) });
    }
}

/** A reset liveness module leaves its page-level listeners behind even after its last unsubscribe. */
export function captureResumeListeners(...additionalEvents: string[]) {
    const events = new Set(["online", "resume", "visibilitychange", ...additionalEvents]);
    const targets: EventTarget[] = [window, document];
    const registrations = targets.map((target) => ({ target, add: vi.spyOn(target, "addEventListener") }));
    return () => {
        for (const { target, add } of registrations) {
            for (const [type, listener, options] of add.mock.calls) {
                if (events.has(type)) {
                    target.removeEventListener(type, listener, options);
                }
            }
            add.mockRestore();
        }
    };
}

/** Start the real feed for one module graph. Stop it before restoring timers and globals. */
export function startTestFeed(feed: typeof import("../eventFeed")) {
    FakeSocket.instances = [];
    vi.stubGlobal("WebSocket", FakeSocket);
    const removeListeners = captureResumeListeners();
    feed.startEventFeed();
    return () => {
        feed.stopEventFeed();
        removeListeners();
    };
}
