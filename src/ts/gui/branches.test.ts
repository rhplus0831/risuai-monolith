import { describe, expect, it, vi } from "vitest";
import { getChatBranches } from "./branches";

const state = vi.hoisted(() => ({
    character: { chaId: "c", type: "character", firstMessage: "Greeting", alternateGreetings: [] } as any,
    chats: new Map<string, any>(),
    active: [] as { id: string }[],
}));

vi.mock("../storage/characterStore.svelte", () => ({
    findCharacter: (chaId: string) => (chaId === state.character.chaId ? state.character : undefined),
}));

// Every chat of this test follows its owner's card.
vi.mock("../storage/characterVersions.svelte", () => ({
    effectiveCharacter: ({ chaId }: { chaId: string }) =>
        chaId === state.character.chaId ? state.character : undefined,
}));

vi.mock("../storage/chatStore.svelte", () => ({
    activeChatList: (chaId: string) => (chaId === state.character.chaId ? state.active : []),
    findChat: ({ chatId }: { chaId: string; chatId: string }) => state.chats.get(chatId),
}));

describe("getChatBranches", () => {
    it("builds a deep branching tree iteratively without recursive stack overflow or quadratic copying", () => {
        const depth = 600;
        const shared = Array.from({ length: depth }, (_, i) => ({
            role: i % 2 === 0 ? "user" : "char",
            data: `turn-${i}`,
            chatId: `m-${i}`,
        }));
        const branchA = [...shared, { role: "user", data: "branch-a", chatId: "a-end" }];
        const branchB = [...shared, { role: "user", data: "branch-b", chatId: "b-end" }];

        state.active = [{ id: "chat-a" }, { id: "chat-b" }];
        state.chats.clear();
        state.chats.set("chat-a", { id: "chat-a", fmIndex: -1, message: branchA });
        state.chats.set("chat-b", { id: "chat-b", fmIndex: -1, message: branchB });

        const rendered = getChatBranches("c");
        // Greeting + 600 shared + 2 distinct leaf nodes = 603 nodes total.
        expect(rendered).toHaveLength(depth + 3);
        const leaves = rendered.filter((node) => node.y === depth + 1);
        expect(leaves).toHaveLength(2);
        expect(leaves.map((node) => ({ x: node.x, chatId: node.chatId, multiChild: node.multiChild }))).toEqual([
            { x: 0, chatId: "chat-a", multiChild: true },
            { x: 1, chatId: "chat-b", multiChild: true },
        ]);
        expect(leaves[0].connectY).toBe(depth);
        expect(leaves[1].connectY).toBe(depth);
    });
});
