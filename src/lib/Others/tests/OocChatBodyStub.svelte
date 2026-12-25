<script lang="ts">
    import type { ComponentProps } from "svelte";
    import type ChatBody from "../../ChatScreens/ChatBody.svelte";

    let {
        msgDisplay,
        role,
        idx,
        translated = $bindable(false),
        translating = $bindable(false),
        retranslate = $bindable(false),
        mediaRoot,
    }: ComponentProps<typeof ChatBody> = $props();
    let self: HTMLElement | undefined = $state();
</script>

<!-- Expose the real child's input boundary without loading the Markdown/translation pipeline. -->
<div
    data-chat-body
    data-msg-display={msgDisplay}
    data-role={role}
    data-idx={idx}
    data-opens-media={!!self && !!mediaRoot?.contains(self)}
    bind:this={self}
>
    {msgDisplay}
</div>
<button type="button" data-test-translate aria-pressed={translated} onclick={() => (translated = !translated)}>
    Translate
</button>
