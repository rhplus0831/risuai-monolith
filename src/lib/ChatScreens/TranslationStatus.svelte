<script module lang="ts">
    /** Whole seconds as `m:ss`. */
    export function formatTranslationElapsed(ms: number): string {
        const seconds = Math.max(0, Math.floor(ms / 1000));
        return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
    }
</script>

<script lang="ts">
    import { LoaderCircleIcon, XIcon } from "@lucide/svelte";
    import { language } from "src/lang";
    import type { StoredTranslationStatus } from "src/ts/translator/storedTranslation.svelte";

    /**
     * A message row's translation status, under its body and outside the body element (`Chat.svelte`'s
     * `bodyRoot`, which copy, partial edit and selection read): waiting for its turn, running with the
     * provider request it is on when the run makes several (`2/6`), the time since it started, and its
     * re-sent attempts, or failed with Retry and dismiss. With `onCancel`, a waiting or running state
     * has a Cancel button. The state's label is the live region; the part, the time and the retries
     * change beside it, so a screen reader announces each state once rather than every second.
     */
    interface Props {
        status: StoredTranslationStatus;
        onRetry?: () => void;
        onDismiss?: () => void;
        onCancel?: () => void;
    }

    let { status, onRetry, onDismiss, onCancel }: Props = $props();

    let now = $state(Date.now());
    $effect(() => {
        if (status.kind !== "running") return;
        const startedAt = status.startedAt;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const update = () => {
            now = Date.now();
            // Wakes at the next whole second since the start, so the count turns on time.
            timer = setTimeout(update, 1000 - (Math.max(0, now - startedAt) % 1000));
        };
        update();
        return () => clearTimeout(timer);
    });
    const label = $derived(
        status.kind === "waiting"
            ? language.translationStatus.waiting
            : status.kind === "running"
              ? language.translationStatus.running
              : language.translationFailed,
    );
</script>

<div
    class="mt-1 flex min-w-0 flex-wrap items-center gap-x-1.5 text-xs leading-5 text-textcolor2"
    data-translation-status={status.kind}
>
    {#if status.kind !== "failed"}
        <LoaderCircleIcon size={14} class="shrink-0 animate-spin motion-reduce:animate-none" aria-hidden="true" />
    {/if}
    <span role="status" class:text-danger-500={status.kind === "failed"}>{label}</span>
    {#if status.kind === "running"}
        {#if status.part}
            <span class="tabular-nums" data-translation-part>{status.part.index}/{status.part.total}</span>
        {/if}
        <span class="tabular-nums" data-translation-elapsed>· {formatTranslationElapsed(now - status.startedAt)}</span>
        {#if status.retry}
            <span data-translation-retry
                >· {language.serverJob.retried.replace("{count}", () => String(status.retry))}</span
            >
        {/if}
    {/if}
    {#if status.kind !== "failed" && onCancel}
        <button
            type="button"
            class="rounded px-1 text-textcolor underline underline-offset-2 hover:opacity-80"
            onclick={() => onCancel?.()}
        >
            {language.cancel}
        </button>
    {:else if status.kind === "failed"}
        <button
            type="button"
            class="rounded px-1 text-textcolor underline underline-offset-2 hover:opacity-80"
            onclick={() => onRetry?.()}
        >
            {language.translationStatus.retry}
        </button>
        <button
            type="button"
            class="rounded p-0.5 text-textcolor2 hover:text-textcolor"
            aria-label={language.translationStatus.dismiss}
            title={language.translationStatus.dismiss}
            onclick={() => onDismiss?.()}
        >
            <XIcon size={14} aria-hidden="true" />
        </button>
    {/if}
</div>
