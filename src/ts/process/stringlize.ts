import type { OpenAIChat } from "./index.svelte";
import { getUserName } from "../util";

/** Trim WebLLM output at the first system or speaker marker, using the request's captured names. */
export function unstringlizeChat(text: string, formated: OpenAIChat[], char = "", userName = getUserName()) {
    const speakers = new Set([char, userName, "system note", "system"]);
    for (const message of formated) {
        if (message.name) speakers.add(message.name);
    }

    let end = text.length;
    for (const name of speakers) {
        if (!name) continue;
        for (const separator of [":", "："]) {
            const index = text.indexOf(name + separator);
            if (index >= 0 && index < end) end = index;
        }
    }
    return end === text.length ? text : text.slice(0, end).trim();
}
