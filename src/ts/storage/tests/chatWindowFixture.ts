import { expect, onTestFinished, vi } from "vitest";
import type { Chat } from "../../../../shared/database";
import { chatReadRevision, seedChats, findChat, loadChatWindow, type ChatRef } from "../chatStore.svelte";
import * as resourceClient from "../resourceClient";

/** Serve indexed slices and full reads of an installed fixture through the real chat store. */
export function chatWindowFixture(ref: ChatRef) {
    const stored = JSON.parse(JSON.stringify(findChat(ref)!)) as Chat;
    const revision = "00000000-0000-0000-0000-000000000000:1:1";
    seedChats(
        [{ characterId: ref.chaId, id: ref.chatId, revision }],
        [{ characterId: ref.chaId, revision, ids: [ref.chatId] }],
    );
    let beforeFullRead = async () => {};
    const read = vi.spyOn(resourceClient, "readRefs").mockImplementation(async (_refs, options) => {
        const revision = chatReadRevision(ref)!;
        const record = {
            characterId: ref.chaId,
            id: ref.chatId,
            revision,
            trashedAt: null,
            data: structuredClone(stored),
        };
        if (options?.chatWindows?.length) {
            const request = options.chatWindows[0];
            if (
                options.chatWindows.length !== 1 ||
                request.limit === undefined ||
                request.messageId !== undefined ||
                request.fromMessageId !== undefined ||
                request.tailFromMessageId !== undefined
            ) {
                throw new Error(
                    "chatWindowFixture expects one indexed window with an explicit limit. Use StoreBackedServer for message anchors or batched reads.",
                );
            }
            const start =
                request.startIndex ?? Math.max(0, (request.beforeIndex ?? stored.message.length) - request.limit);
            record.data.message = record.data.message.slice(start, start + request.limit);
            return {
                epoch: revision.split(":")[0],
                items: [],
                chatWindows: [
                    {
                        ...record,
                        startIndex: start,
                        totalMessages: stored.message.length,
                        hasOlder: start > 0,
                        hasNewer: start + record.data.message.length < stored.message.length,
                        omittedMeta: [],
                        memoCount: 0,
                        oocCount: 0,
                    },
                ],
            };
        }
        expect(options?.chats).toEqual([{ characterId: ref.chaId, id: ref.chatId }]);
        await beforeFullRead();
        return { epoch: revision.split(":")[0], items: [], chats: [record] };
    });
    onTestFinished(() => read.mockRestore());
    return {
        stored,
        read,
        holdFullRead: (wait: () => Promise<void>) => {
            beforeFullRead = wait;
        },
        fullReads: () => read.mock.calls.filter(([, options]) => options?.chats?.length).length,
        page: async (startIndex: number, limit: number, merge = false) => {
            expect(await loadChatWindow(ref, { startIndex, limit }, merge)).toBe(true);
        },
    };
}
