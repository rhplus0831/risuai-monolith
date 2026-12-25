<script lang="ts">
    // Asks which servers the shown content of a chat may load pictures, sounds and other files from. It is part of the
    // page, not a dialog: the chat works without an answer, its pictures stay closed.
    import { language } from "src/lang";
    import { answerMedia, mediaQuestion } from "src/ts/parser/remoteMediaTrust.svelte";
    import Button from "../UI/GUI/Button.svelte";
    import CheckInput from "../UI/GUI/CheckInput.svelte";

    /** `chaId`: the owner of the chat, whose record keeps the answer. */
    let { chaId }: { chaId: string } = $props();

    const question = $derived(mediaQuestion(chaId));
    const servers = $derived(question.map(({ server }) => server));
    /** Starts over with another chat. A server that comes later is ticked like the rest. */
    let unticked = $derived.by((): string[] => {
        void chaId;
        return [];
    });
    const ticked = $derived(servers.filter((server) => !unticked.includes(server)));

    function readable(address: string) {
        try {
            return decodeURI(address);
        } catch {
            return address;
        }
    }
</script>

{#if question.length > 0}
    <div
        role="region"
        aria-label={language.remoteMedia.ask}
        class="m-2 rounded-md border border-darkborderc bg-darkbg p-3 text-sm text-textcolor"
    >
        <p class="font-semibold">{language.remoteMedia.ask}</p>
        <p class="mt-1 text-textcolor2">{language.remoteMedia.warning}</p>
        <ul class="mt-2 max-h-40 overflow-y-auto space-y-2">
            {#each question as { server, href } (server)}
                <li>
                    <CheckInput
                        name={server}
                        className="break-all"
                        check={!unticked.includes(server)}
                        onChange={(on) => {
                            unticked = on ? unticked.filter((other) => other !== server) : [...unticked, server];
                        }}
                    />
                    <p class="line-clamp-2 break-all pl-7 text-xs text-textcolor2" title={href}>
                        {language.remoteMedia.example.replace("{address}", () => readable(href))}
                    </p>
                </li>
            {/each}
        </ul>
        <div class="mt-3 flex gap-2">
            <Button
                size="sm"
                className="min-h-11 flex-1"
                disabled={ticked.length === 0}
                onclick={() =>
                    answerMedia(
                        chaId,
                        ticked,
                        servers.filter((server) => unticked.includes(server)),
                    )}>{language.remoteMedia.load}</Button
            >
            <Button
                size="sm"
                styled="outlined"
                className="min-h-11 flex-1"
                onclick={() => answerMedia(chaId, [], servers, true)}>{language.remoteMedia.refuse}</Button
            >
        </div>
    </div>
{/if}
