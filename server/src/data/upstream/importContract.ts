// Keep the route independent of the database codec and converters loaded by the import worker.

/** The staged store that commit verifies and installs. */
export const STAGED_DATABASE_FILE = "resources.sqlite";
/** Each extracted asset is staged at `assets/<i>`, where `i` is its index in the plan. */
export const STAGED_ASSETS_DIR = "assets";

export type UpstreamSaveFormat = "raw" | "gzip" | "streamGzip" | "block" | "unknownVersion" | "headerless";

/** Refusal of a database decode with the detected format and a user-facing reason. */
export class UpstreamFormatError extends Error {
    readonly format: UpstreamSaveFormat;

    constructor(format: UpstreamSaveFormat, message: string) {
        super(message);
        this.name = "UpstreamFormatError";
        this.format = format;
    }
}
