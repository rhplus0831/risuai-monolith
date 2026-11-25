import type { ContextMemoryQuietThread } from "../../../../../shared/contextReport.ts";
import { isValidResourceId } from "../../../../../shared/resources.ts";
import {
    MEMORY_THREAD_STATES,
    type MemoryEvent,
    type MemoryThread,
    type ReadEntry,
    STRUCTURED_MEMORY_LIMITS,
    storedMemoryGreeting,
    storedMemorySources,
} from "../../../../../shared/structuredMemory.ts";
import { isPlainObject } from "../../../../../shared/valueKinds.ts";

/** A malformed thread-change block supplies no anchors, even when some of its ids are readable. */
function namedThreads(value: unknown): string[] {
    if (
        !isPlainObject(value) ||
        !Array.isArray(value.add) ||
        !value.add.every(
            (addition) =>
                isPlainObject(addition) &&
                typeof addition.title === "string" &&
                Array.isArray(addition.who) &&
                addition.who.every((person) => typeof person === "string"),
        ) ||
        !Array.isArray(value.close) ||
        !Array.isArray(value.transitions)
    ) {
        return [];
    }
    const ids: string[] = [];
    for (const id of value.close) {
        if (typeof id !== "string") return [];
        ids.push(id);
    }
    for (const transition of value.transitions) {
        if (
            !isPlainObject(transition) ||
            typeof transition.threadId !== "string" ||
            !MEMORY_THREAD_STATES.some((state) => state === transition.to)
        ) {
            return [];
        }
        ids.push(transition.threadId);
    }
    return ids;
}

/** Count recorded replies after each unresolved thread's latest event or reminder anchor and list the quietest due threads. */
export function quietThreads(
    events: readonly MemoryEvent[],
    threads: readonly MemoryThread[],
    entries: readonly ReadEntry[],
    recorded: ReadonlySet<string>,
    threadReminderTurns: number,
): { listed: ContextMemoryQuietThread[]; total: number } {
    if (threadReminderTurns === 0 || threads.length === 0 || recorded.size === 0) return { listed: [], total: 0 };

    const positions = new Map<string, number>();
    const greetingIndex = entries.findIndex((entry) => entry.greeting !== undefined);
    let recordedTurns = 0;
    const turnsThrough = entries.map(({ messageId, role, text, greeting }, index) => {
        if (messageId !== undefined) {
            positions.set(messageId, index);
            if (greeting === undefined && role === "char" && recorded.has(messageId) && text.trim() !== "") {
                recordedTurns++;
            }
        }
        return recordedTurns;
    });
    if (recordedTurns < threadReminderTurns) return { listed: [], total: 0 };

    const eventPositions = new Map<string, number>();
    const lastMention = new Map<string, number>();
    for (const event of events) {
        if (!event || event.status === "retracted") continue;
        let place = storedMemoryGreeting(event.greeting) ? greetingIndex : -1;
        for (const { messageId } of storedMemorySources(event.sources)) {
            place = Math.max(place, positions.get(messageId) ?? -1);
        }
        if (place < 0) continue;
        eventPositions.set(event.id, Math.max(place, eventPositions.get(event.id) ?? -1));
        for (const id of namedThreads(event.openThreads)) {
            lastMention.set(id, Math.max(place, lastMention.get(id) ?? -1));
        }
    }

    const due: ContextMemoryQuietThread[] = [];
    for (const thread of threads) {
        if (!isValidResourceId(thread?.id)) continue;
        const { id, state, openedBy, reminder } = thread;
        if ((state !== "open" && state !== "progress" && state !== "partial") || reminder === "never") continue;
        const from =
            isPlainObject(reminder) && typeof reminder.from === "string" ? positions.get(reminder.from) : undefined;
        const opened = typeof openedBy === "string" ? eventPositions.get(openedBy) : undefined;
        const anchor = Math.max(from ?? -1, opened ?? -1, lastMention.get(id) ?? -1);
        if (anchor < 0) continue;
        const turns = recordedTurns - turnsThrough[anchor];
        if (turns >= threadReminderTurns) due.push({ id, turns });
    }

    due.sort((a, b) => b.turns - a.turns);
    return { listed: due.slice(0, STRUCTURED_MEMORY_LIMITS.reportedQuietThreads), total: due.length };
}
