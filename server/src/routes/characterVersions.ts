import type { Hono, MiddlewareHandler } from "hono";
import type {
    CharacterVersionActivateRequest,
    CharacterVersionDeleteRequest,
    CharacterVersionMergeRequest,
} from "../../../shared/characterVersions.ts";
import { isValidResourceId, RESOURCE_EPOCH_HEADER } from "../../../shared/resources.ts";
import type { ResourceStore } from "../data/resourceStore.ts";
import type { MaintenanceGate } from "../data/snapshots.ts";
import { readJsonBody } from "../http/body.ts";
import type { AppEnv } from "../types.ts";
import type { AuthStore } from "./auth.ts";
import { limitedBody } from "./limitedBody.ts";
import { storeErrorResponse } from "./resources.ts";

export const CHARACTER_VERSIONS_PATH = "/api/character-versions";

type Body = Record<string, unknown>;

/** Whether the body holds every `required` key, and no key outside `required` and `optional`. */
function hasExactKeys(body: Body, required: readonly string[], optional: readonly string[] = []): boolean {
    return (
        required.every((key) => Object.hasOwn(body, key)) &&
        Object.keys(body).every((key) => required.includes(key) || optional.includes(key))
    );
}

const optionalBoolean = (value: unknown): value is boolean | undefined =>
    value === undefined || typeof value === "boolean";

function mergeRequest(body: Body): CharacterVersionMergeRequest | null {
    const {
        targetChaId,
        sourceChaId,
        targetRevision,
        sourceRevision,
        snapshotLabel,
        existingChatsMode,
        pruneOrphanedLoreOverrides,
    } = body;
    if (
        !hasExactKeys(
            body,
            ["targetChaId", "sourceChaId", "targetRevision", "sourceRevision", "snapshotLabel", "existingChatsMode"],
            ["pruneOrphanedLoreOverrides"],
        ) ||
        !isValidResourceId(targetChaId) ||
        !isValidResourceId(sourceChaId) ||
        targetChaId === sourceChaId ||
        typeof targetRevision !== "string" ||
        typeof sourceRevision !== "string" ||
        typeof snapshotLabel !== "string" ||
        (existingChatsMode !== "pinPrevious" && existingChatsMode !== "followLatest") ||
        !optionalBoolean(pruneOrphanedLoreOverrides)
    ) {
        return null;
    }
    return {
        targetChaId,
        sourceChaId,
        targetRevision,
        sourceRevision,
        snapshotLabel,
        existingChatsMode,
        pruneOrphanedLoreOverrides,
    };
}

function activateRequest(body: Body): CharacterVersionActivateRequest | null {
    const { characterId, versionId, revision, snapshotLabel, pinUnpinnedChats, pruneOrphanedLoreOverrides } = body;
    if (
        !hasExactKeys(
            body,
            ["characterId", "versionId", "revision", "snapshotLabel"],
            ["pinUnpinnedChats", "pruneOrphanedLoreOverrides"],
        ) ||
        !isValidResourceId(characterId) ||
        !isValidResourceId(versionId) ||
        typeof revision !== "string" ||
        typeof snapshotLabel !== "string" ||
        !optionalBoolean(pinUnpinnedChats) ||
        !optionalBoolean(pruneOrphanedLoreOverrides)
    ) {
        return null;
    }
    return { characterId, versionId, revision, snapshotLabel, pinUnpinnedChats, pruneOrphanedLoreOverrides };
}

function deleteRequest(body: Body): CharacterVersionDeleteRequest | null {
    const { characterId, versionId, revision } = body;
    if (
        !hasExactKeys(body, ["characterId", "versionId", "revision"]) ||
        !isValidResourceId(characterId) ||
        !isValidResourceId(versionId) ||
        typeof revision !== "string"
    ) {
        return null;
    }
    return { characterId, versionId, revision };
}

/**
 * `POST /api/character-versions/{merge,activate,delete}`: the changes of a character's version
 * snapshots that span the character, a snapshot record, and the character's chats, each applied by
 * one store transaction (`mergeCharacterVersion`, `activateCharacterVersion`,
 * `deleteCharacterVersion`). A request takes exactly its type's keys (`shared/characterVersions.ts`)
 * and the epoch header; any other shape is 400 `InvalidCharacterVersionRequest`. A refusal of the
 * store answers 409 with its object, and a change answers 200.
 */
export function registerCharacterVersionRoutes(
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
    const actions = {
        merge(body: Body, epoch: string | undefined) {
            const request = mergeRequest(body);
            return request && store.mergeCharacterVersion(request, epoch, characterHeld);
        },
        activate(body: Body, epoch: string | undefined) {
            const request = activateRequest(body);
            return request && store.activateCharacterVersion(request, epoch, characterHeld);
        },
        delete(body: Body, epoch: string | undefined) {
            const request = deleteRequest(body);
            return request && store.deleteCharacterVersion(request, epoch);
        },
    };
    for (const action of ["merge", "activate", "delete"] as const) {
        app.post(`${CHARACTER_VERSIONS_PATH}/${action}`, limiter, authenticated, limitBody, async (c) => {
            try {
                maintenance.assertOpen();
                const parsed = await readJsonBody(c);
                maintenance.assertOpen();
                if (!parsed.ok) return parsed.response;
                const result = actions[action](parsed.body, c.req.header(RESOURCE_EPOCH_HEADER));
                if (!result) return c.json({ error: "InvalidCharacterVersionRequest" }, 400);
                return "error" in result ? c.json(result, 409) : c.json(result, 200);
            } catch (error) {
                return storeErrorResponse(c, error);
            }
        });
    }
}
