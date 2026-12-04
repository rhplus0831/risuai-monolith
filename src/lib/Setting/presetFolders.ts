import { groupByFolder, type ItemFolder } from "../../../shared/itemFolders.ts";
import { compareByName, folderChoices, folderDisplayName } from "./Pages/Module/moduleCatalog";

export type ListedPreset = { id: string; name?: string; image?: string; archived?: boolean };

export type PresetEntry = {
    id: string;
    preset: ListedPreset;
    index: number;
    /** Position in the active or archived list before grouping, matching the prompt preset hotkeys. */
    visibleIndex: number;
};

/** Groups the current view without changing the underlying order of presets or shortcut numbers. */
export function presetFolderCatalog(
    presets: readonly ListedPreset[],
    folders: readonly ItemFolder[],
    archived: boolean | null,
    labels: { unnamed: string; noFolder: string },
) {
    const entries: PresetEntry[] = [];
    presets.forEach((preset, index) => {
        if (archived === null || (preset.archived === true) === archived) {
            entries.push({ id: preset.id, preset, index, visibleIndex: entries.length });
        }
    });
    const listedFolders = archived === true ? [] : folders;
    const groups = groupByFolder(entries, listedFolders);
    return {
        count: entries.length,
        root: groups.root,
        folders: groups.folders
            .sort((a, b) => compareByName(a.folder, b.folder))
            .map((group) => ({ ...group, name: folderDisplayName(group.folder.name, labels.unnamed) })),
        choices: folderChoices(listedFolders, labels.unnamed, labels.noFolder),
    };
}
