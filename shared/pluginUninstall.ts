export const PLUGIN_UNINSTALL_PATH = "/api/plugins/uninstall";

export type PluginUninstallRequest = { name: string; baseRevision: string; deleteOwnedStorage: boolean };

/** A changed record can be reconstructed only from the exact base revision; null keys require readback. */
export type PluginUninstallAcknowledgement =
    | { state: "absent"; revision: null }
    | { state: "unchanged"; revision: string }
    | { state: "changed"; baseRevision: string; revision: string; removedKeys: string[] | null };

export type PluginUninstallResult = {
    version: 1;
    epoch: string;
    /** removedKeys names plugin entries; all matching entries were removed. */
    plugins: PluginUninstallAcknowledgement;
    /** removedKeys names entries inside _ownedPluginStorage, never other namespaces. */
    pluginStorage: PluginUninstallAcknowledgement;
    removedPluginCount: number;
    removedOwnedCount: number;
};
