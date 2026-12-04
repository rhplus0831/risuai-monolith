export const PLUGIN_UNINSTALL_PATH = "/api/plugins/uninstall";

export type PluginUninstallRequest = { name: string; baseRevision: string; deleteOwnedStorage: boolean };
export type PluginUninstallResult = {
    epoch: string;
    plugins: { revision: string; data: unknown[] } | null;
    pluginStorage: { revision: string; data: Record<string, unknown> } | null;
    removedPluginCount: number;
    removedOwnedCount: number;
};
