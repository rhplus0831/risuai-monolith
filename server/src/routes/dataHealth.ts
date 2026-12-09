import type { Hono, MiddlewareHandler } from "hono";
import { DATA_HEALTH_REPAIR_PATH, DATA_HEALTH_SCAN_PATH } from "../../../shared/dataHealth.ts";
import { RESOURCE_EPOCH_HEADER } from "../../../shared/resources.ts";
import { createDataHealth, DataHealthConflictError } from "../data/dataHealth.ts";
import { compressedJson } from "../http/compressedJson.ts";
import { InsufficientStorageError } from "../http/diskSpace.ts";
import { readJsonBody } from "../http/body.ts";
import type { AppEnv } from "../types.ts";
import type { AuthStore } from "./auth.ts";
import { limitedBody } from "./limitedBody.ts";
import { storeErrorResponse } from "./resources.ts";

export function registerDataHealthRoutes(
    app: Hono<AppEnv>,
    options: Parameters<typeof createDataHealth>[0] & {
        auth: AuthStore;
        limiter: MiddlewareHandler<AppEnv>;
    },
) {
    const health = createDataHealth(options);
    const noStore: MiddlewareHandler<AppEnv> = async (c, next) => {
        c.header("Cache-Control", "no-store");
        await next();
    };
    const authenticated: MiddlewareHandler<AppEnv> = async (c, next) => (await options.auth.checkAuth(c)) ?? next();
    app.post(DATA_HEALTH_SCAN_PATH, noStore, options.limiter, authenticated, limitedBody(16 * 1024), async (c) => {
        try {
            if (c.req.raw.body) await c.req.arrayBuffer();
            return await compressedJson(c, await health.scan(c.req.header(RESOURCE_EPOCH_HEADER), c.req.raw.signal));
        } catch (error) {
            if (c.req.raw.signal.aborted) return c.json({ error: "DataHealthScanAborted" }, 400);
            if (error instanceof DataHealthConflictError) return c.json({ error: error.message }, 409);
            return storeErrorResponse(c, error);
        }
    });
    app.post(DATA_HEALTH_REPAIR_PATH, noStore, options.limiter, authenticated, limitedBody(16 * 1024), async (c) => {
        const { signal } = c.req.raw;
        try {
            const parsed = await readJsonBody(c);
            if (!parsed.ok) return parsed.response;
            return c.json(await health.repair(parsed.body.actions, c.req.header(RESOURCE_EPOCH_HEADER), signal));
        } catch (error) {
            if (signal.aborted) return c.json({ error: "The repair request was aborted" }, 400);
            if (error instanceof DataHealthConflictError) return c.json({ error: error.message }, 409);
            if (error instanceof InsufficientStorageError) return c.json({ error: error.message }, 507);
            return storeErrorResponse(c, error);
        }
    });
}
