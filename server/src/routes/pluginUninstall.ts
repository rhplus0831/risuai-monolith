import type { Hono, MiddlewareHandler } from "hono";
import { PLUGIN_UNINSTALL_PATH } from "../../../shared/pluginUninstall.ts";
import { RESOURCE_EPOCH_HEADER, RESOURCE_KIND, SINGLETON_RESOURCE_ID } from "../../../shared/resources.ts";
import { ResourceConflictError, type ResourceStore } from "../data/resourceStore.ts";
import type { MaintenanceGate } from "../data/snapshots.ts";
import { readJsonBody } from "../http/body.ts";
import type { AppEnv } from "../types.ts";
import type { AuthStore } from "./auth.ts";
import { limitedBody } from "./limitedBody.ts";
import { storeErrorResponse } from "./resources.ts";

export function registerPluginUninstallRoutes(
    app: Hono<AppEnv>,
    {
        store,
        auth,
        limiter,
        maintenance,
    }: {
        store: ResourceStore;
        auth: AuthStore;
        limiter: MiddlewareHandler<AppEnv>;
        maintenance: MaintenanceGate;
    },
) {
    app.post(
        PLUGIN_UNINSTALL_PATH,
        async (c, next) => {
            c.header("Cache-Control", "no-store");
            await next();
        },
        limiter,
        async (c, next) => (await auth.checkAuth(c)) ?? next(),
        limitedBody(16 * 1024),
        async (c) => {
            try {
                const parsed = await readJsonBody(c);
                if (!parsed.ok) return parsed.response;
                const { name, baseRevision, deleteOwnedStorage } = parsed.body;
                if (
                    typeof name !== "string" ||
                    !name ||
                    name.includes("\u0000") ||
                    typeof baseRevision !== "string" ||
                    !baseRevision ||
                    typeof deleteOwnedStorage !== "boolean"
                ) {
                    return c.json({ error: "Invalid plugin uninstall request" }, 400);
                }
                maintenance.assertOpen();
                store.assertEpoch(c.req.header(RESOURCE_EPOCH_HEADER));
                const acknowledgement = store.deletePluginAndOwnedStorage(name, { baseRevision, deleteOwnedStorage });
                return c.json(acknowledgement, 200);
            } catch (error) {
                if (error instanceof ResourceConflictError) {
                    return c.json(
                        {
                            error: "Revision conflict",
                            current: error.current,
                            conflicts: [
                                { kind: RESOURCE_KIND.plugins, id: SINGLETON_RESOURCE_ID, current: error.current },
                            ],
                        },
                        409,
                    );
                }
                return storeErrorResponse(c, error);
            }
        },
    );
}
