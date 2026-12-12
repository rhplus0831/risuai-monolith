import { settings } from "../../storage/settingsViews.svelte";
import { cleanPluginPermissionGrants } from "./permissionIdentity";

export type V3Runtime = typeof import("./v3.svelte");
type RuntimeOperations = Pick<
    V3Runtime,
    | "getV3PluginInstance"
    | "withChatOutputChats"
    | "loadV3Plugins"
    | "onPluginWorkChange"
    | "pluginGuestsSettled"
    | "pluginWorkIdle"
    | "removeOrphanPluginPermissionGrants"
>;

let runtime: RuntimeOperations | undefined;
let hasGuests: (() => boolean) | undefined;
let pending: Promise<V3Runtime> | undefined;

/** Registers the live operations when another caller imported the sandbox module first. */
export function registerV3Runtime(operations: RuntimeOperations, hasRunningGuests: () => boolean) {
    runtime = operations;
    hasGuests = hasRunningGuests;
}

export function hasRunningV3Plugins() {
    return hasGuests?.() ?? false;
}

export function loadedV3Runtime() {
    return runtime;
}

export function loadV3Runtime() {
    return (pending ??= import("./v3.svelte").then(
        (module) => {
            runtime ??= module;
            return module;
        },
        (error: unknown) => {
            pending = undefined;
            throw error;
        },
    ));
}

export async function reviewPluginPermissions(...args: Parameters<V3Runtime["reviewPluginPermissions"]>) {
    return (await loadV3Runtime()).reviewPluginPermissions(...args);
}

export async function resetPluginPermissions(...args: Parameters<V3Runtime["resetPluginPermissions"]>) {
    return (await loadV3Runtime()).resetPluginPermissions(...args);
}

export function removeOrphanPluginPermissionGrants() {
    return runtime ? runtime.removeOrphanPluginPermissionGrants() : cleanPluginPermissionGrants(settings.plugins ?? []);
}
