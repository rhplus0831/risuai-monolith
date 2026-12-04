import type { Hono, MiddlewareHandler } from "hono";
import { DATA_HEALTH_REPAIR_PATH, DATA_HEALTH_SCAN_PATH } from "../../../shared/dataHealth.ts";
import { RESOURCE_EPOCH_HEADER } from "../../../shared/resources.ts";
import { createDataHealth, DataHealthGenerationConflictError } from "../data/dataHealth.ts";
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
            return c.json(health.scan(c.req.header(RESOURCE_EPOCH_HEADER)));
        } catch (error) {
            return storeErrorResponse(c, error);
        }
    });
    app.post(DATA_HEALTH_REPAIR_PATH, noStore, options.limiter, authenticated, limitedBody(16 * 1024), async (c) => {
        try {
            const parsed = await readJsonBody(c);
            if (!parsed.ok) return parsed.response;
            return c.json(await health.repair(parsed.body.actions, c.req.header(RESOURCE_EPOCH_HEADER)));
        } catch (error) {
            if (error instanceof DataHealthGenerationConflictError) return c.json({ error: error.message }, 409);
            if (error instanceof InsufficientStorageError) return c.json({ error: error.message }, 507);
            return storeErrorResponse(c, error);
        }
    });
}
