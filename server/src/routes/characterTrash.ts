import type { Hono, MiddlewareHandler } from "hono";
import { isValidResourceId, RESOURCE_EPOCH_HEADER } from "../../../shared/resources.ts";
import type { ResourceStore } from "../data/resourceStore.ts";
import type { MaintenanceGate } from "../data/snapshots.ts";
import { readJsonBody } from "../http/body.ts";
import { compressedJson } from "../http/compressedJson.ts";
import type { AppEnv } from "../types.ts";
import type { AuthStore } from "./auth.ts";
import { limitedBody } from "./limitedBody.ts";
import { storeErrorResponse } from "./resources.ts";

export const CHARACTER_TRASH_PATH = "/api/character-trash";

export function registerCharacterTrashRoutes(
    app: Hono<AppEnv>,
    {
        store,
        auth,
        limiter,
        maintenance,
        characterHeld,
    }: {
        store: ResourceStore;
        auth: AuthStore;
        limiter: MiddlewareHandler<AppEnv>;
        maintenance: MaintenanceGate;
        characterHeld: (characterId: string) => boolean;
    },
) {
    const authenticated: MiddlewareHandler<AppEnv> = async (c, next) => {
        const denied = await auth.checkAuth(c);
        if (denied) return denied;
        await next();
    };
    const limitBody = limitedBody(16 * 1024);
    for (const action of ["trash", "restore", "delete"] as const) {
        app.post(`${CHARACTER_TRASH_PATH}/${action}`, limiter, authenticated, limitBody, async (c) => {
            try {
                maintenance.assertOpen();
                const parsed = await readJsonBody(c);
                maintenance.assertOpen();
                if (!parsed.ok) return parsed.response;
                const { characterId, revision } = parsed.body;
                if (
                    !isValidResourceId(characterId) ||
                    typeof revision !== "string" ||
                    Object.keys(parsed.body).some((key) => !["characterId", "revision"].includes(key))
                ) {
                    return c.json({ error: "InvalidCharacterTrashRequest" }, 400);
                }
                const result = store.changeCharacterTrash(
                    action,
                    { characterId, revision },
                    c.req.header(RESOURCE_EPOCH_HEADER),
                    characterHeld,
                );
                return "error" in result ? c.json(result, 409) : await compressedJson(c, result);
            } catch (error) {
                return storeErrorResponse(c, error);
            }
        });
    }
}
