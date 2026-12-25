import { textHash } from "../../textHash.ts";
import type { RPCToolCallContent } from "./host.ts";

/** A record by kind and id, or an entry of one of its lists by the list and the entry's name after them. */
type ReadTarget = readonly string[];

/** The chats used last whose reads are kept. */
const MAX_CHATS = 256;

// Only hashes are kept, since the texts can be long. A missing text counts as an empty one.
const hashOf = (value: unknown) => textHash(JSON.stringify(value ?? ""));

/**
 * What one chat's model last read, or wrote itself, of the fields the tools change. A field that holds something else
 * by now was edited in the meantime, and a write based on the older text would replace that edit.
 */
export class ReadMemory {
    private readonly targets = new Map<string, Map<string, string>>();

    /** `from` is the entry's target before a write renamed it: what was known of it holds under the new name too. */
    remember(
        target: ReadTarget,
        values: Record<string, unknown>,
        fields: readonly string[] = Object.keys(values),
        from: ReadTarget = target,
    ) {
        const known = new Map(this.targets.get(JSON.stringify(from)));
        for (const field of fields) known.set(field, hashOf(values[field]));
        this.targets.set(JSON.stringify(target), known);
    }

    /** The model deleted the entry itself, so its name is free again. */
    forget(target: ReadTarget) {
        this.targets.delete(JSON.stringify(target));
    }

    /**
     * The refusal to add an entry under the name of one the model read: that one was renamed, edited (which names an
     * entry without a label anew) or deleted since. Given once, so a call that means a new entry goes through next.
     */
    missing(target: ReadTarget): RPCToolCallContent[] | null {
        if (!this.targets.delete(JSON.stringify(target))) return null;
        return [
            {
                type: "text",
                text: `Error: Not done, because the entry "${target.at(-1)}" was renamed, edited or deleted after you last read it. List the entries again and wait for the answer before you change or add one.`,
            },
        ];
    }

    /** The refusal when one of `fields` no longer holds what the model knows, or null. A field it never read passes. */
    refusal(
        target: ReadTarget,
        stored: Record<string, unknown>,
        fields: readonly string[] = Object.keys(stored),
    ): RPCToolCallContent[] | null {
        const known = this.targets.get(JSON.stringify(target));
        const changed = fields.filter((field) => known?.has(field) && known.get(field) !== hashOf(stored[field]));
        if (changed.length === 0) return null;
        // The calls of one reply run in order: with the read in the same one, the repeated write would pass unseen.
        return [
            {
                type: "text",
                text: `Error: Not done, because these fields were edited after you last read or wrote them: ${changed.join(", ")}. Read them again and wait for the answer, then repeat the call based on their current values.`,
            },
        ];
    }
}

/** Each chat's `ReadMemory`: a read and the write that follows it are separate calls, often in separate replies. */
export function createChatReads() {
    const chats = new Map<string, ReadMemory>();
    return (characterId: string | undefined, chatId: string | undefined): ReadMemory => {
        const key = JSON.stringify([characterId, chatId]);
        const reads = chats.get(key) ?? new ReadMemory();
        chats.delete(key);
        chats.set(key, reads);
        if (chats.size > MAX_CHATS) chats.delete(chats.keys().next().value!);
        return reads;
    };
}
