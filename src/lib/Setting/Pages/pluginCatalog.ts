import { groupByFolder, type ItemFolder } from "../../../../shared/itemFolders.ts";
import type { RisuPlugin } from "../../../../shared/plugins.ts";
import { compareByName } from "./Module/moduleCatalog";

export type PluginCatalogRow = { plugin: RisuPlugin; identity: symbol };

/** Names determine membership, and the row identity distinguishes plugins that share a name. */
export function pluginCatalog(plugins: readonly PluginCatalogRow[], folders: readonly ItemFolder[]) {
    const groups = groupByFolder(
        plugins.map(({ plugin, identity }) => ({ id: plugin.name, plugin, identity })),
        folders,
    );
    groups.folders.sort((a, b) => compareByName(a.folder, b.folder));
    return groups;
}

export function folderEnableAction(plugins: readonly PluginCatalogRow[]) {
    const enabledCount = plugins.filter(({ plugin }) => plugin.enabled).length;
    return { enabledCount, totalCount: plugins.length, enable: enabledCount < plugins.length };
}
