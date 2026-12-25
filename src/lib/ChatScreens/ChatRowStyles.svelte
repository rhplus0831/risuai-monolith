<script lang="ts">
    // A chat row's uses of its chat screen's shared stylesheets (`chatStyles.ts`).
    // Renders nothing; `ChatBody` mounts it only under a registry.
    import { untrack } from "svelte";
    import { type ChatStyle, getChatStyleRegistry } from "../../ts/parser/chatStyles";
    import { holdsClosedMedia, openRemoteCss } from "../../ts/parser/remoteMedia";
    import { mediaGate, waitForMedia } from "../../ts/parser/remoteMediaTrust.svelte";
    import { currentChatRef, type ChatRef } from "../../ts/storage/chatStore.svelte";

    interface Props {
        /** The CSS and sanitized attributes of the row's shared styles, in document order. */
        styles: readonly ChatStyle[];
        /** The row's message index (-1: the greeting). */
        messageIndex: number;
        /** The row's chat, whose answers open closed media in the CSS. */
        chatRef?: ChatRef | null;
    }

    let { styles, messageIndex, chatRef }: Props = $props();

    const registry = getChatStyleRegistry();
    // By value: a body rendered again with the same CSS and attributes keeps its uses.
    const wanted = $derived(JSON.stringify([messageIndex, styles]));

    $effect(() => {
        wanted;
        if (!registry) return;
        const closed = untrack(() => styles.some(({ css }) => holdsClosedMedia(css)));
        const gate = closed ? mediaGate((chatRef ?? currentChatRef())?.chaId) : undefined;
        const waiting = new Map<string, string>();
        const releases = untrack(() =>
            styles.map((style, slot) => {
                const opened = gate && { ...style, css: openRemoteCss(style.css, gate.mayLoad, waiting) };
                return registry.acquire(opened ?? style, messageIndex, slot);
            }),
        );
        if (gate) releases.push(waitForMedia(gate, waiting));
        return () => {
            for (const release of releases) release();
        };
    });
</script>
