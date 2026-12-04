import { MAX_LUA_INLAY_NAME_LENGTH, type ImageOrientation } from "./jobs.ts";
import { isPlainObject } from "./valueKinds.ts";

export type NAICharacterPrompt = {
    prompt: string;
    negative?: string;
    position?: { x: number; y: number };
};

export type NAIImageGenOptions = {
    characters?: NAICharacterPrompt[];
    use_coords?: boolean;
};

/** Fork limits for Lua image generation options. Prompt lengths count UTF-16 code units. */
export const MAX_NAI_CHARACTERS = 6;
export const MAX_NAI_CHARACTER_PROMPT_LENGTH = 4096;
export const MAX_IMAGE_OPTIONS_JSON_BYTES = 64 * 1024;

export type LuaImageOptions = NAIImageGenOptions & { orientation?: ImageOrientation; name?: string };
export type LuaImageOptionsResult = { ok: true; options: LuaImageOptions } | { ok: false; error: string };

function invalid(message: string): LuaImageOptionsResult {
    return { ok: false, error: `Error: ${message}` };
}

/** Missing or invalid axes use NAI's automatic placement; the request builder clamps finite axes. */
function positionAxis(value: unknown): number {
    return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function characterPrompt(raw: unknown, index: number): NAICharacterPrompt | string {
    const label = `Image character ${index + 1}`;
    if (!isPlainObject(raw)) {
        return `${label} must be an object`;
    }
    for (const key of ["prompt", "negative"] as const) {
        if (raw[key] !== undefined && typeof raw[key] !== "string") {
            return `${label} ${key} must be a string`;
        }
        if (typeof raw[key] === "string" && raw[key].length > MAX_NAI_CHARACTER_PROMPT_LENGTH) {
            return `${label} ${key} must be at most ${MAX_NAI_CHARACTER_PROMPT_LENGTH} characters`;
        }
    }
    const result: NAICharacterPrompt = {
        prompt: (raw.prompt as string | undefined) ?? "",
        negative: (raw.negative as string | undefined) ?? "",
    };
    if (raw.position !== undefined) {
        if (!isPlainObject(raw.position)) {
            return `${label} position must be an object`;
        }
        result.position = { x: positionAxis(raw.position.x), y: positionAxis(raw.position.y) };
    }
    return result;
}

function characterList(raw: unknown): NAICharacterPrompt[] | string {
    // An empty Lua table can cross the JSON bridge as an object instead of an array.
    if (isPlainObject(raw) && Object.keys(raw).length === 0) {
        return [];
    }
    const listError = "Image characters must be a list with no gaps or named keys";
    if (!Array.isArray(raw)) {
        return listError;
    }
    if (raw.length > MAX_NAI_CHARACTERS) {
        return `Image characters must contain at most ${MAX_NAI_CHARACTERS} entries`;
    }
    if (Object.keys(raw).length !== raw.length) {
        return listError;
    }
    const characters: NAICharacterPrompt[] = [];
    for (let index = 0; index < raw.length; index++) {
        if (!Object.hasOwn(raw, index)) {
            return listError;
        }
        const character = characterPrompt(raw[index], index);
        if (typeof character === "string") {
            return character;
        }
        characters.push(character);
    }
    return characters;
}

/** Validate an options object without mutation; explicit non-boolean use_coords is refused. */
export function validateLuaImageOptions(raw: unknown): LuaImageOptionsResult {
    if (raw === undefined) {
        return { ok: true, options: {} };
    }
    if (!isPlainObject(raw)) {
        return invalid("Image options must be an object");
    }
    if (Object.hasOwn(raw, "__luaEncodeError")) {
        return invalid("Image options could not be JSON encoded");
    }
    if (Object.hasOwn(raw, "__luaOptionsTooLarge")) {
        return invalid(`Image options must be at most ${MAX_IMAGE_OPTIONS_JSON_BYTES} JSON bytes`);
    }
    const { orientation, name, use_coords } = raw;
    if (orientation !== undefined && orientation !== "landscape" && orientation !== "portrait") {
        const received = typeof orientation === "object" ? "an object" : String(orientation);
        return invalid("Image orientation must be landscape or portrait, received " + received);
    }
    if (name !== undefined && typeof name !== "string") {
        return invalid("Image name must be a string");
    }
    if (typeof name === "string" && name.length > MAX_LUA_INLAY_NAME_LENGTH) {
        return invalid(`Image name must be at most ${MAX_LUA_INLAY_NAME_LENGTH} characters`);
    }
    if (use_coords !== undefined && typeof use_coords !== "boolean") {
        return invalid("Image use_coords must be a boolean");
    }
    const options: LuaImageOptions = {};
    if (orientation === "landscape" || orientation === "portrait") options.orientation = orientation;
    if (typeof name === "string" && name !== "") options.name = name;
    if (typeof use_coords === "boolean") options.use_coords = use_coords;
    if (raw.characters !== undefined) {
        const characters = characterList(raw.characters);
        if (typeof characters === "string") {
            return invalid(characters);
        }
        options.characters = characters;
    }
    return { ok: true, options };
}

/** Parse the Lua bridge's bounded JSON, returning ordinary awaitable errors for malformed input. */
export function parseLuaImageOptions(raw: unknown): LuaImageOptionsResult {
    if (raw === undefined || raw === null || raw === "") {
        return validateLuaImageOptions(undefined);
    }
    if (typeof raw !== "string") {
        return invalid("Image options must be JSON text");
    }
    if (
        raw.length > MAX_IMAGE_OPTIONS_JSON_BYTES ||
        new TextEncoder().encode(raw).byteLength > MAX_IMAGE_OPTIONS_JSON_BYTES
    ) {
        return invalid(`Image options must be at most ${MAX_IMAGE_OPTIONS_JSON_BYTES} JSON bytes`);
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch {
        return invalid("Image options must be valid JSON");
    }
    return validateLuaImageOptions(parsed);
}
