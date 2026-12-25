import { onDestroy } from "svelte";
import { writable } from "svelte/store";
import { vi } from "vitest";
import type { ChatRef, StreamingEntry } from "src/ts/storage/chatStore.svelte";
import { createChatStoreMock } from "src/ts/storage/tests/chatStoreMock";
import { createGlobalApiMock } from "src/ts/tests/globalApiMock";
import { createStoresMock } from "src/ts/tests/storesMock";

export type Message = {
    chatId: string;
    data: string;
    role: "char" | "user";
    disabled?: boolean | { legacy: true };
    isComment?: boolean;
};
type RowProps = {
    messageId: string;
    message: string;
    isComment: boolean;
    idx: number;
    absoluteChatIndex: number;
    name: string;
    img: string | Promise<string>;
    largePortrait: boolean;
    rerollIcon: boolean;
    onReroll: () => void;
    unReroll: () => void;
    onOpenInlineEditor?: (reveal?: boolean) => void;
    onCloseInlineEditor?: () => void;
    onEditing?: () => void;
};
type Row = {
    props: RowProps;
    updates: Record<string, unknown>[];
    element: HTMLElement;
    editing: boolean;
    destroyed: boolean;
    rendered: Promise<void>;
    settle: () => void;
    reject: (error: Error) => void;
    resetRender: () => void;
};
export const state = { rows: [] as Row[], windowStart: 0 };

export function createChatRowMock() {
    return {
        default: (anchor: Node, props: RowProps) => {
            const createRenderWait = () => {
                let settle!: () => void;
                let reject!: (error: Error) => void;
                const rendered = new Promise<void>((resolve, rejectRender) => {
                    settle = resolve;
                    reject = rejectRender;
                });
                return { rendered, settle, reject };
            };
            const initial = createRenderWait();
            const row: Row = {
                props,
                updates: [],
                element: anchor.parentElement!,
                editing: false,
                destroyed: false,
                ...initial,
                resetRender: () => Object.assign(row, createRenderWait()),
            };
            row.element.dataset.messageId = props.messageId;
            state.rows.push(row);
            onDestroy(() => {
                row.destroyed = true;
            });
            return {
                updateRow: (update: Record<string, unknown>) => row.updates.push(update),
                isEditing: () => row.editing,
                whenRendered: () => row.rendered,
            };
        },
    };
}

export function createRowSettingsMock() {
    const settings = $state({
        ui: {
            theme: "standard",
            autoScrollToNewMessage: false,
            alwaysScrollToNewMessage: false,
            chatLoadAdditionalPages: 15,
        },
    });
    return { settings };
}

export function createRowCharactersMock() {
    return {
        getCharImage: vi.fn((path: string, _type: string, thumb?: number) =>
            thumb === undefined ? `image:${path}:original` : `image:${path}`,
        ),
    };
}

export function createRowStoresMock() {
    return createStoresMock({
        createSimpleCharacter: vi.fn(() => ({ type: "simple" as const, chaId: "c", customscript: [] })),
        ReloadChatPointer: writable({}),
        reloadChatKey: (id: string | undefined, idx: number) => (id !== undefined ? `m:${id}` : `i:${idx}`),
    });
}

const streaming: Record<string, StreamingEntry> = $state({});

export function setStreamingState(ref: ChatRef, entry: StreamingEntry | null) {
    if (entry === null) delete streaming[`${ref.chaId}/${ref.chatId}`];
    else streaming[`${ref.chaId}/${ref.chatId}`] = entry;
}

export function createRowChatStoreMock() {
    const selection = $state({ chaId: "c", chatId: "chat" });
    // Chat key → its messages locked by a generation, and those of them that streamed.
    const locks: Record<string, string[]> = $state({});
    const streamed: Record<string, string[]> = $state({});
    return {
        ...createChatStoreMock({
            currentChatRef: () => selection,
            chatWindow: () => (state.windowStart ? { startIndex: state.windowStart } : undefined),
            selectedChatId: () => selection.chatId,
            streamingEntry: (ref: { chaId: string; chatId: string } | null) =>
                (ref === null ? undefined : streaming[`${ref.chaId}/${ref.chatId}`]) ?? null,
            isMessageLocked: (ref: { chaId: string; chatId: string } | null, messageId: string | undefined) =>
                ref !== null && messageId !== undefined && !!locks[`${ref.chaId}/${ref.chatId}`]?.includes(messageId),
            isMessageStreamed: (ref: { chaId: string; chatId: string } | null, messageId: string | undefined) =>
                ref !== null &&
                messageId !== undefined &&
                !!streamed[`${ref.chaId}/${ref.chatId}`]?.includes(messageId),
        }),
        // The test's own driver of the locks above; no such export exists.
        setLockedMessages: (
            ref: { chaId: string; chatId: string },
            messageIds: string[],
            streamedIds: string[] = [],
        ) => {
            locks[`${ref.chaId}/${ref.chatId}`] = messageIds;
            streamed[`${ref.chaId}/${ref.chatId}`] = streamedIds;
        },
    };
}

export function createRowGlobalApiMock() {
    const chatFoldedStateMessageIndex = $state({ index: -1 });
    return createGlobalApiMock({ chatFoldedStateMessageIndex });
}

export function createRowsProps(input: Message[], window: number, suspendTrim: boolean) {
    const props = $state({
        messages: input,
        currentCharacter: { chaId: "c", name: "Char", image: "char.png", type: "character", largePortrait: false },
        currentUsername: "User",
        userIcon: "user.png",
        userIconPortrait: false,
        onReroll: () => {},
        unReroll: () => {},
        loadPages: window,
        suspendTrim,
        capture: false,
        revealing: false,
        holding: false,
        hasNewUnreadMessage: false,
        onTrim: undefined as undefined | ((keep: number) => number | undefined),
    });
    return props;
}
