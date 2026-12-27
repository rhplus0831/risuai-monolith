<script lang="ts">
    import { CompassIcon } from "@lucide/svelte";
    import { untrack } from "svelte";
    import { language } from "src/lang";
    import { cssImportTrust } from "src/ts/parser/cssImportTrust.svelte";
    import { parseOnboardingHTML } from "src/ts/parser/parser.svelte";
    import { holdsClosedMedia } from "src/ts/parser/remoteMedia";
    import { mediaGate, openMedia } from "src/ts/parser/remoteMediaTrust.svelte";
    import { type ChatRef, findChat } from "src/ts/storage/chatStore.svelte";
    import type { ClientCharacter } from "src/ts/storage/characterStore.svelte";
    import type { character, CharacterOnboarding } from "src/ts/storage/database.svelte";
    import { ReloadGUIPointer, SafeModeStore } from "src/ts/stores.svelte";
    import type { DeepReadonly } from "../../../shared/readonly.ts";

    interface Props {
        char: DeepReadonly<character | ClientCharacter>;
        onboarding: DeepReadonly<CharacterOnboarding>;
        chatRef?: ChatRef | null;
        onclick: () => void;
    }

    let { char, onboarding, chatRef = null, onclick }: Props = $props();

    const customHTML = $derived($SafeModeStore ? "" : (onboarding.floatingButtonHTML?.trim() ?? ""));
    const currentChat = $derived(chatRef ? findChat(chatRef) : undefined);
    const stateFingerprint = $derived(
        `${$ReloadGUIPointer}:${cssImportTrust.cssImportPolicyVersion}:${currentChat?.onboardingDone ? "1" : "0"}:${JSON.stringify(currentChat?.scriptstate ?? {})}`,
    );

    let renderedHTML = $state("");
    let root = $state<HTMLDivElement | null>(null);
    let renderSeq = 0;

    const gate = $derived(holdsClosedMedia(renderedHTML) ? mediaGate(chatRef?.chaId ?? char.chaId) : undefined);

    $effect(() => {
        if (root && renderedHTML && gate) {
            return openMedia(root, gate);
        }
    });

    $effect(() => {
        const html = customHTML;
        const targetChar = char;
        const targetChatRef = chatRef;
        void stateFingerprint;
        if (!html || !targetChar) {
            renderSeq++;
            renderedHTML = "";
            return;
        }
        untrack(() => {
            void renderButton(html, targetChar, targetChatRef);
        });
    });

    async function renderButton(
        html: string,
        targetChar: DeepReadonly<character | ClientCharacter>,
        targetChatRef: ChatRef | null,
    ) {
        const seq = ++renderSeq;
        try {
            const nextHTML = await parseOnboardingHTML(html, targetChar, { chatRef: targetChatRef });
            if (seq !== renderSeq) {
                return;
            }
            renderedHTML = nextHTML;
        } catch {
            if (seq !== renderSeq) {
                return;
            }
            renderedHTML = "";
        }
    }
</script>

{#if customHTML}
    {#key `${$ReloadGUIPointer} ${gate?.key}`}
        <div
            class="chattext max-w-[260px] max-h-[160px] overflow-hidden cursor-pointer"
            role="button"
            tabindex="0"
            title={onboarding.title || language.onboarding}
            aria-label={onboarding.title || language.onboarding}
            bind:this={root}
            {onclick}
            onkeydown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onclick();
                }
            }}
        >
            {@html renderedHTML}
        </div>
    {/key}
{:else}
    <button
        type="button"
        class="bg-blue-500 text-white px-4 py-2 rounded-full shadow-lg flex items-center gap-2 hover:bg-blue-600 transition-colors"
        title={onboarding.title || language.onboarding}
        aria-label={onboarding.title || language.onboarding}
        {onclick}
    >
        <CompassIcon size={20} />
    </button>
{/if}
