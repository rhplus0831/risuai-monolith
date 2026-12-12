import { untrack } from "svelte";
import { assetExtension, assetMimeType } from "../../shared/assetMime.ts";
import type { RisuModule } from "./process/modules";
import {
    characterFieldPlain,
    isFrozenAssetList,
    isRecordWrapper,
    moduleFieldPlain,
    wrapperFieldStamp,
} from "./storage/records.svelte";

type AssetList = readonly (readonly [string, string, string])[];

const characterNames = new WeakMap<AssetList, { stamp: number; names: readonly string[] }>();
const moduleNames = new WeakMap<AssetList, readonly string[]>();
const frozenNames = new WeakMap<AssetList, readonly string[]>();

/** Imported V3 assets can name their extension "unknown". Use the stored key for those and older pairs. */
export function assetPreviewKind(asset: readonly string[]) {
    const key = asset[1];
    if (typeof key !== "string") return null;
    const ext = asset[2];
    const mime = assetMimeType(typeof ext === "string" && ext && ext !== "unknown" ? ext : assetExtension(key));
    if (mime.startsWith("image/")) return "image";
    if (mime === "video/mp4") return "video";
    if (mime === "audio/mpeg") return "audio";
    return null;
}

/** Keep the source index of every imported tuple, including one without a searchable name. */
function searchName(asset: AssetList[number]): string {
    const name = asset?.[0];
    return typeof name === "string" ? name.toLowerCase() : "";
}

/**
 * Shared by the character editor and sticker picker. Never subscribes to individual names. A record's
 * frozen list (immutable) keeps its names by identity; a wrapper of a list of another shape by stamp.
 */
export function characterAssetNames(chaId: string, assets: AssetList): readonly string[] {
    return untrack(() => {
        if (isFrozenAssetList(assets)) {
            const known = frozenNames.get(assets);
            if (known) return known;
            const names = assets.map(searchName);
            frozenNames.set(assets, names);
            return names;
        }
        const stamp = wrapperFieldStamp(assets);
        const cached = characterNames.get(assets);
        if (stamp !== null && cached?.stamp === stamp) {
            return cached.names;
        }
        const plain = isRecordWrapper(assets) ? characterFieldPlain<AssetList>(chaId, "additionalAssets") : assets;
        const names = (plain ?? []).map(searchName);
        if (stamp !== null) {
            characterNames.set(assets, { stamp, names });
        }
        return names;
    });
}

/** The plain field copy is shared and read-only; only our separate name array is lowercased. */
export function moduleAssetNames(module: Pick<RisuModule, "assets">): readonly string[] {
    return untrack(() => {
        const assets = moduleFieldPlain(module, "assets");
        if (!assets) return [];
        const cached = moduleNames.get(assets);
        if (cached) return cached;
        const names = assets.map(searchName);
        moduleNames.set(assets, names);
        return names;
    });
}

/** Source indices in list order. Names must be lowercased; the nonempty query lowercased and trimmed. */
export function matchingAssetIndices(names: readonly string[], query: string): number[] {
    const indices: number[] = [];
    for (let index = 0; index < names.length; index++) {
        if (names[index].includes(query)) indices.push(index);
    }
    return indices;
}
