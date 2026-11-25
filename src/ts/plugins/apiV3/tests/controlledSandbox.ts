import { vi } from "vitest";
import type { GuestStartup } from "../factory";

export const sandboxes: ControlledSandbox[] = [];
export const guestStartup = vi.fn<() => Promise<GuestStartup>>().mockResolvedValue("ready");

/** The iframe boundary. Tests drive the API installed for each guest and its startup and activity reports. */
export class ControlledSandbox {
    readonly startup = guestStartup();
    idle = true;
    listener: (() => void) | null = null;
    constructor(readonly api: Record<string, (...args: any[]) => any>) {
        sandboxes.push(this);
    }
    run() {}
    isIdle() {
        return this.idle;
    }
    onActivityChanged(listener: () => void) {
        this.listener = listener;
    }
    terminate = vi.fn(() => {
        this.idle = true;
    });
}
