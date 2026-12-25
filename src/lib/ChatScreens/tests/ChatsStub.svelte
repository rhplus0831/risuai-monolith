<script module lang="ts">
    import type { ComponentProps } from "svelte";
    import type Chats from "../Chats.svelte";

    type ChatsProps = ComponentProps<typeof Chats>;
    export interface ChatsControl {
        followsLatest: (props: ChatsProps) => boolean;
        scrollToLatestMessage: (props: ChatsProps) => void;
        readProps: (() => ChatsProps) | null;
        setHolding: ((holding: boolean) => void) | null;
        setRevealing?: ((revealing: boolean) => void) | null;
        setNewMessage?: ((unread: boolean) => void) | null;
        /** Mounts the transcript window with a clickable control per row. */
        rows?: {
            clicked: (index: number) => void;
            /** A row form's submit reached the row. */
            submitted?: (index: number) => void;
            /** What `whenRendered` waits for; settled at once without it. */
            rendered?: () => Promise<void>;
        };
    }

    let control: ChatsControl;
    export function setChatsControl(next: ChatsControl) {
        control = next;
    }
</script>

<script lang="ts">
    import { readScreenshotSelection } from "../screenshotSelection";
    let {
        holding = $bindable(false),
        revealing = $bindable(false),
        hasNewUnreadMessage = $bindable(false),
        ...props
    }: ChatsProps = $props();
    const screenshotSelection = readScreenshotSelection();

    const readProps = () => ({ ...props, holding, revealing, hasNewUnreadMessage });
    control.readProps = readProps;
    control.setHolding = (held) => {
        holding = held;
    };
    control.setRevealing = (next) => {
        revealing = next;
    };
    control.setNewMessage = (unread) => {
        hasNewUnreadMessage = unread;
    };

    export function followsLatest() {
        return control.followsLatest(readProps());
    }

    export function scrollToLatestMessage() {
        control.scrollToLatestMessage(readProps());
    }

    export function whenRendered() {
        return control.rows?.rendered?.() ?? Promise.resolve();
    }

    const rows = control.rows;
    // Newest first in the DOM. Indexes address the held messages, including the unmounted prefix.
    const shown = $derived.by(() => {
        const last = props.messages.length - 1;
        const end = Math.min(props.windowEnd ?? last, last);
        const start = Math.max(0, end + 1 - props.loadPages);
        return props.messages
            .slice(start, end + 1)
            .map((message, offset) => ({ message, index: start + offset }))
            .reverse();
    });
</script>

<!-- The transcript's reply controls invoke the callbacks supplied by the real screen. -->
<button class="button-icon-unreroll" onclick={props.unReroll}>Undo Reroll</button>
<button class="button-icon-reroll" onclick={props.onReroll}>Reroll</button>
{#if rows}
    {#each shown as { message, index } (message.chatId ?? index)}
        <div
            class="risu-chat"
            data-chat-index={index}
            data-chat-id={message.chatId ?? ""}
            data-screenshot-selected={screenshotSelection?.has(message.chatId ? `id:${message.chatId}` : `#${index}`) ||
                undefined}
        >
            <button class="row-control" onclick={() => rows.clicked(index)}>{message.data}</button>
            <form
                class="row-form"
                onsubmit={(event) => {
                    event.preventDefault();
                    rows.submitted?.(index);
                }}
            >
                <input name="answer" />
            </form>
        </div>
    {/each}
{/if}
