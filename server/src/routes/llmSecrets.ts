import type { Context, Hono, MiddlewareHandler } from "hono";
import {
    maskSecrets,
    parseSecretPath,
    writeSecret,
    WRITE_ONLY_KINDS,
    type WriteOnlyKind,
    type SecretPath,
} from "../../../shared/llmSecrets.ts";
import { RESOURCE_EPOCH_HEADER, SINGLETON_RESOURCE_ID } from "../../../shared/resources.ts";
import { isPlainObject } from "../../../shared/valueKinds.ts";
import type { ResourceKindRegistry } from "../data/kinds.ts";
import { ResourceConflictError, type ResourceStore } from "../data/resourceStore.ts";
import type { MaintenanceGate } from "../data/snapshots.ts";
import { readJsonBody } from "../http/body.ts";
import type { AppEnv } from "../types.ts";
import type { AuthStore } from "./auth.ts";
import { limitedBody } from "./limitedBody.ts";
import { storeErrorResponse } from "./resources.ts";

/** A credential is text a user pastes; anything larger is refused. */
const MAX_SECRET_LENGTH = 64 * 1024;
const MAX_CREDENTIAL_BODY_BYTES = 128 * 1024;

export function isCredentialRoute(path: string): boolean {
    return Object.values(WRITE_ONLY_KINDS).some(({ route }) => path === route || path.startsWith(`${route}/`));
}

/**
 * Registers the same credential-write contract for each write-only kind in `WRITE_ONLY_KINDS`
 * (`shared/llmSecrets.ts`): `/api/llm-secrets/*` for `llmSecrets`, `/api/secrets/*` for `secrets`.
 * These routes are the only way a client writes those kinds' credentials.
 *
 * - `PUT <route>/<path>` `{ value, baseRevision }`: sets the credential (an empty value
 *   clears a leaf and removes a map entry);
 * - `DELETE <route>/<path>?baseRevision=`: clears it;
 *
 * JWT and the authenticated limiter, `x-resource-epoch` (412), the maintenance gate (503), the
 * record's revision (409 `{ error, revision }`), 400 for a bad path or value, 413 for a PUT over
 * 128 KiB. The app marks every response no-store. Each successful request answers
 * `{ epoch, revision, data }` with the masked record. The path segments are decoded once from the
 * raw pathname. No value is logged or echoed.
 */
export function registerLlmSecretRoutes(
    app: Hono<AppEnv>,
    arg: {
        store: ResourceStore;
        kinds: ResourceKindRegistry;
        auth: AuthStore;
        limiter: MiddlewareHandler<AppEnv>;
        maintenance: MaintenanceGate;
    },
) {
    const { store, kinds, auth, limiter, maintenance } = arg;
    const authenticated: MiddlewareHandler<AppEnv> = async (c, next) => (await auth.checkAuth(c)) ?? next();
    const limitBody = limitedBody(MAX_CREDENTIAL_BODY_BYTES);
    for (const resourceKind of Object.keys(WRITE_ONLY_KINDS) as WriteOnlyKind[]) {
        const PREFIX = `${WRITE_ONLY_KINDS[resourceKind].route}/`;
        const kind = kinds.get(resourceKind);

        const pathOf = (url: string): SecretPath | null => {
            const pathname = new URL(url).pathname.replace(/\/+$/, "");
            return pathname.startsWith(PREFIX) ? parseSecretPath(pathname.slice(PREFIX.length), resourceKind) : null;
        };

        /** Reads, changes, and writes the record in one synchronous block (atomic with its revision check). */
        const update = (
            c: Context<AppEnv>,
            baseRevision: string,
            change: (record: Record<string, any>) => Record<string, any>,
        ) => {
            if (!kind) {
                return c.json({ error: "Unknown resource kind" }, 404);
            }
            try {
                maintenance.assertOpen();
                store.assertEpoch(c.req.header(RESOURCE_EPOCH_HEADER));
                const current = store.get(kind, SINGLETON_RESOURCE_ID);
                if (!current) {
                    throw new ResourceConflictError(null);
                }
                const saved = store.put(
                    kind,
                    SINGLETON_RESOURCE_ID,
                    change(current.data as Record<string, any>),
                    baseRevision,
                );
                return c.json({
                    epoch: store.epoch(),
                    revision: saved.revision,
                    data: maskSecrets(saved.data as Record<string, unknown>, resourceKind),
                });
            } catch (error) {
                return storeErrorResponse(c, error);
            }
        };

        /**
         * PUT <route>/<path>: { value, baseRevision }, with JWT and x-resource-epoch, for each
         * WRITE_ONLY_KINDS route: /api/llm-secrets for llmSecrets, /api/secrets for secrets.
         * Returns { epoch, revision, data } with the masked record; 400 invalid path/body/value, 409
         * { error, revision } stale record, 412 stale epoch, 413 oversized body, and 503 with
         * Retry-After: 5 during maintenance or shutdown.
         */
        app.put(`${PREFIX}*`, limiter, authenticated, limitBody, async (c) => {
            const path = pathOf(c.req.url);
            if (!path) {
                return c.json({ error: "Unknown credential path" }, 400);
            }
            const read = await readJsonBody(c);
            if (!read.ok) {
                return read.response;
            }
            const body = read.body;
            if (
                !isPlainObject(body) ||
                typeof body.value !== "string" ||
                body.value.length > MAX_SECRET_LENGTH ||
                typeof body.baseRevision !== "string"
            ) {
                return c.json({ error: "Body must be { value: string, baseRevision: string }" }, 400);
            }
            const value = body.value;
            return update(c, body.baseRevision, (record) => writeSecret(record, path, value, resourceKind));
        });

        /**
         * DELETE <route>/<path>?baseRevision=<token> clears one credential for each WRITE_ONLY_KINDS
         * route: /api/llm-secrets for llmSecrets, /api/secrets for secrets. The PUT's authentication,
         * epoch, masked response and error contract also apply here.
         */
        app.delete(`${PREFIX}*`, limiter, authenticated, async (c) => {
            const path = pathOf(c.req.url);
            if (!path) {
                return c.json({ error: "Unknown credential path" }, 400);
            }
            const baseRevision = c.req.query("baseRevision");
            if (baseRevision === undefined) {
                return c.json({ error: "baseRevision query parameter required" }, 400);
            }
            return update(c, baseRevision, (record) => writeSecret(record, path, "", resourceKind));
        });
    }
}
