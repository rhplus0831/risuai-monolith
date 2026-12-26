import isEqual from "lodash/isEqual";

/** Compares adapter-produced compact JSON, key order aside; only equal-length texts are parsed. */
export function sameJson(a: string, b: string): boolean {
    if (a === b) {
        return true;
    }
    if (a.length !== b.length) {
        return false;
    }
    try {
        return isEqual(JSON.parse(a), JSON.parse(b));
    } catch {
        return false;
    }
}
