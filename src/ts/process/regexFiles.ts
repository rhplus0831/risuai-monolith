import { settings } from "../storage/settingsViews.svelte";
import { language } from "src/lang";
import { alertError, alertNormal } from "../alert";
import { downloadFile } from "../globalApi.svelte";
import { type customscript } from "../storage/database.svelte";
import { selectSingleFile } from "../util";
import { readRegexRows } from "../../../shared/scripts/regexRows.ts";

/**
 * Regex script file import and export for the character, module, and preset editors. The shared
 * engine runs on the server through `server/src/scripts/worker.ts`; `edittrans` is applied in
 * the tab by `src/ts/translator/translator.ts`.
 */

/** Without an explicit list, exports the legacy `settings.globalscript`, which is not an execution source. */
export function exportRegex(s?: customscript[]) {
    const script = s ?? settings.globalscript;
    const data = Buffer.from(
        JSON.stringify({
            type: "regex",
            data: script,
        }),
        "utf-8",
    );
    downloadFile(`regexscript_export.json`, data);
    alertNormal(language.successExport);
}

/**
 * Appends a file's scripts to the supplied list in place and returns it (a new list if omitted).
 * A malformed file alerts and leaves the list unchanged, including when only the last row is invalid.
 */
export async function importRegex(o?: customscript[]): Promise<customscript[]> {
    o = o ?? [];
    const file = await selectSingleFile(["json"]);
    if (!file) {
        return o;
    }
    const filedata = file.data;
    if (!filedata) {
        return o;
    }
    try {
        const imported = JSON.parse(Buffer.from(filedata).toString("utf-8"));
        const scripts = imported?.type === "regex" ? readRegexRows(imported.data) : null;
        if (!scripts) {
            alertError(language.errors.noData);
            return o;
        }
        for (const script of scripts) o.push(script);
    } catch {
        alertError(language.errors.noData);
    }
    return o;
}
