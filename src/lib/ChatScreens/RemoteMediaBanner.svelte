<script lang="ts">
    // Says that the shown content of a chat wants pictures, sounds and other files from other servers. It is part of the
    // page, not a dialog: the chat works without an answer, its pictures stay closed. The page can be covered or
    // reworded by that very content, so only `askAboutServers` lets a server in.
    import { language } from "src/lang";
    import { askAboutServers, closeServerDialog } from "src/ts/gui/serverDialog";
    import { answerMedia, mediaQuestion } from "src/ts/parser/remoteMediaTrust.svelte";
    import Button from "../UI/GUI/Button.svelte";

    /** `chaId`: the owner of the chat, whose record keeps the answer. */
    let { chaId }: { chaId: string } = $props();

    const question = $derived(mediaQuestion(chaId));

    // By its value: the object that holds it is made anew now and then, and must not close the dialog.
    const owner = $derived(chaId);
    $effect(() => {
        void owner;
        return closeServerDialog;
    });

    /** Answers for the servers that `asked` lists, not for one that comes meanwhile. */
    function answer(asked: typeof question, allowed: string[], quiet = false) {
        const refused = asked.map(({ server }) => server).filter((server) => !allowed.includes(server));
        answerMedia(chaId, allowed, refused, quiet);
    }

    async function choose() {
        const asked = question;
        const { ask: title, warning, load: agree } = language.remoteMedia;
        const allowed = await askAboutServers({ title, warning, servers: asked, choose: true, agree });
        if (allowed) answer(asked, allowed);
    }
</script>

{#if question.length > 0}
    <div
        role="region"
        aria-label={language.remoteMedia.askInChat}
        class="m-2 flex flex-wrap items-center gap-2 rounded-md border border-darkborderc bg-darkbg p-3 text-sm text-textcolor"
    >
        <p class="min-w-0 flex-1 basis-60">{language.remoteMedia.askInChat}</p>
        <Button size="sm" className="min-h-11" onclick={choose}>{language.remoteMedia.choose}</Button>
        <Button size="sm" styled="outlined" className="min-h-11" onclick={() => answer(question, [], true)}
            >{language.remoteMedia.refuse}</Button
        >
    </div>
{/if}
