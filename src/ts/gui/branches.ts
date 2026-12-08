import { greetingText } from "../../../shared/greetings.ts";
import { findCharacter } from "../storage/characterStore.svelte";
import { effectiveCharacter } from "../storage/characterVersions.svelte";
import { activeChatList, findChat } from "../storage/chatStore.svelte";

type ChatBranch = {
    children: Map<string, ChatBranch>;
    maxChildren: number;
    /** The chat the branch was first seen in (its id; `""` for the root). */
    chatId: string;
};

function search(path: Iterable<string>, branch: ChatBranch, chatId: string) {
    for (const key of path) {
        let child = branch.children.get(key);
        if (!child) {
            child = { children: new Map(), maxChildren: 1, chatId };
            branch.children.set(key, child);
        }
        branch = child;
    }
}

function getMaxChildren(root: ChatBranch) {
    const pending = [root];
    const order: ChatBranch[] = [];
    while (pending.length) {
        const node = pending.pop()!;
        order.push(node);
        for (const child of node.children.values()) pending.push(child);
    }
    for (let i = order.length - 1; i >= 0; i--) {
        const node = order[i];
        node.maxChildren = node.children.size ? 0 : 1;
        for (const child of node.children.values()) node.maxChildren += child.maxChildren;
    }
}

type RenderedBranch = {
    x: number;
    y: number;
    connectX: number;
    connectY: number;
    content: string;
    multiChild: boolean;
    chatId: string;
};

function renderBranch(branch: ChatBranch, x: number, y: number): RenderedBranch[] {
    const rendered: RenderedBranch[] = [];
    const stack = [
        { children: branch.children.entries(), x, y, connectX: -1, connectY: -1, multiChild: branch.children.size > 1 },
    ];
    while (stack.length) {
        const frame = stack.at(-1)!;
        const next = frame.children.next();
        if (next.done) {
            stack.pop();
            continue;
        }
        const [content, child] = next.value;
        const childX = frame.x;
        rendered.push({
            x: childX,
            y: frame.y,
            content,
            connectX: frame.connectX,
            connectY: frame.connectY,
            multiChild: frame.multiChild,
            chatId: child.chatId,
        });
        frame.x += child.maxChildren;
        stack.push({
            children: child.children.entries(),
            x: childX,
            y: frame.y + 1,
            connectX: childX,
            connectY: frame.y,
            multiChild: child.children.size > 1,
        });
    }
    return rendered;
}

/**
 * The branch view of a character's chats (every chat's greeting and messages as a tree). Reads the
 * loaded chats synchronously: the caller pins the character's chats and awaits `loadChats` first.
 */
export function getChatBranches(chaId: string) {
    const character = findCharacter(chaId);

    const mainBranch: ChatBranch = {
        children: new Map(),
        maxChildren: 0,
        chatId: "",
    };
    if (!character) {
        return [];
    }

    for (const entry of activeChatList(chaId)) {
        const chat = findChat({ chaId, chatId: entry.id });
        if (!chat) {
            continue;
        }
        // Each chat's greeting comes from the card it uses: a chat pinned to a character version
        // shows its snapshot's greeting (the head's until that snapshot is loaded).
        const fm = greetingText(effectiveCharacter({ chaId, chatId: entry.id }) ?? character, chat.fmIndex);
        const hashes: string[] = [simpleHasher(fm)];
        for (const message of chat.message) {
            hashes.push(simpleHasher(message.data));
        }

        search(hashes, mainBranch, entry.id);
    }

    getMaxChildren(mainBranch);

    return renderBranch(mainBranch, 0, 0);
}

function simpleHasher(str: string) {
    let hash = 0;
    if (str.length == 0) return "";
    for (let i = 0; i < str.length; i++) {
        const char = str.charCodeAt(i);
        hash = (hash << 5) - hash + char;
        hash = hash & hash; // Convert to 32bit integer
    }
    return hash.toString(36);
}
