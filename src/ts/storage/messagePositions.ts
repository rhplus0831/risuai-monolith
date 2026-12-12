import { untrack } from "svelte";
import { createSubscriber } from "svelte/reactivity";
import type { Chat } from "../../../shared/database.ts";
import type { DeepReadonly } from "../../../shared/readonly.ts";

type MessagePositionIndex = {
    positions: Map<string, number>;
    trackMissing: () => void;
    notifyMissing?: () => void;
};

/** Misses trust the cache. An id or order change must drop the index or extend it and notify its miss readers. */
export class MessagePositions {
    private readonly indexes = new Map<string, MessagePositionIndex>();

    get(key: string) {
        return this.indexes.get(key);
    }

    clear() {
        for (const key of this.indexes.keys()) this.drop(key);
    }

    drop(key: string) {
        const index = this.indexes.get(key);
        this.indexes.delete(key);
        index?.notifyMissing?.();
    }

    build(key: string, chat: DeepReadonly<Chat>): MessagePositionIndex {
        const positions = new Map<string, number>();
        // A hit depends only on its row, even when it is the read that builds the index.
        untrack(() => chat.message.forEach((message, position) => positions.set(message.chatId!, position)));
        const index: MessagePositionIndex = {
            positions,
            trackMissing: createSubscriber((update) => {
                // Cache invalidation may run within a reactive caller. Notify without reading a signal
                // into that caller or writing tracked state during a derived/template evaluation.
                index.notifyMissing = () => untrack(update);
                return () => {
                    index.notifyMissing = undefined;
                };
            }),
        };
        this.drop(key);
        this.indexes.set(key, index);
        return index;
    }

    /** A cached miss subscribes to structural changes; a stale hit rebuilds once and validates again. */
    positionOf(key: string, chat: DeepReadonly<Chat>, id: string): number {
        let index = this.indexes.get(key);
        const built = index === undefined;
        index ??= this.build(key, chat);
        let position = index.positions.get(id);
        if (position !== undefined && chat.message[position]?.chatId === id) {
            return position;
        }
        if (position !== undefined && !built) {
            index = this.build(key, chat);
            position = index.positions.get(id);
            if (position !== undefined && chat.message[position]?.chatId === id) {
                return position;
            }
        }
        index.trackMissing();
        return -1;
    }
}
