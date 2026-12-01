import merge from "lodash/merge";
import { languageEnglish } from "./en";

/**
 * UI locale loaders. Manual selection needs a loader here and an option in
 * `src/ts/setting/languageSettingsData.svelte.ts`. `BROWSER_UI_LANGUAGES` and
 * `BROWSER_UI_LANGUAGE_MAP` in `src/ts/bootstrap.ts` only control first-boot browser-language matching.
 */
const localeLoaders = new Map<string, () => Promise<object>>([
    ["cn", () => import("./cn").then(({ languageChinese }) => languageChinese)],
    ["de", () => import("./de").then(({ languageGerman }) => languageGerman)],
    ["es", () => import("./es").then(({ languageSpanish }) => languageSpanish)],
    ["ko", () => import("./ko").then(({ languageKorean }) => languageKorean)],
    ["vi", () => import("./vi").then(({ languageVietnamese }) => languageVietnamese)],
    ["zh-Hant", () => import("./zh-Hant").then(({ languageChineseTraditional }) => languageChineseTraditional)],
]);
const localeLoads = new Map<string, Promise<object>>();
let languageGeneration = 0;

/** Current UI strings, replaced by `changeLanguage`; English defines the complete type. */
export let language: typeof languageEnglish = languageEnglish;

/** Apply only the latest request, merging locale overrides over a fresh English clone. */
export async function changeLanguage(lang: string): Promise<void> {
    const generation = ++languageGeneration;
    const load = localeLoaders.get(lang);
    if (!load) {
        language = languageEnglish;
        return;
    }

    try {
        let pending = localeLoads.get(lang);
        if (!pending) {
            const loading = load().catch((error) => {
                if (localeLoads.get(lang) === loading) localeLoads.delete(lang);
                throw error;
            });
            localeLoads.set(lang, loading);
            pending = loading;
        }
        const overrides = await pending;
        if (generation === languageGeneration) {
            language = merge(safeStructuredClone(languageEnglish), overrides);
        }
    } catch (error) {
        console.error(error);
        if (generation === languageGeneration) language = languageEnglish;
    }
}
