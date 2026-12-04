import type { Hono } from "hono";
import type { AppEnv } from "../types.ts";

export const HEALTH_PATH = "/health";

export function registerHealthRoute(
    app: Hono<AppEnv>,
    { shuttingDown, isHealthy }: { shuttingDown: () => boolean; isHealthy: () => boolean },
) {
    // Hono dispatches HEAD through GET and removes the response body.
    app.get(HEALTH_PATH, (c) => {
        c.header("Cache-Control", "no-store");
        if (shuttingDown()) {
            c.header("Retry-After", "5");
            return c.json({ status: "shutting_down" }, 503);
        }

        let healthy: boolean;
        try {
            healthy = isHealthy();
        } catch {
            healthy = false;
        }
        return healthy ? c.json({ status: "ok" }) : c.json({ status: "unavailable" }, 503);
    });
}
