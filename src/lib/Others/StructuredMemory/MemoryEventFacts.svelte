<script lang="ts">
    import { language } from "src/lang";
    import type { MemoryRunEventView } from "src/ts/process/structuredMemory.svelte";
    import MemoryLinkButton from "./MemoryLinkButton.svelte";
    import { codeText, memoryEntityLabel, type MemoryEntityLabel, type MemoryEntityResolver } from "./memoryText";

    /** Event changes stay plain text. Resolved live records can open from the text. */
    interface Props {
        event: MemoryRunEventView;
        pageTitles?: ReadonlyMap<string, string> | null;
        threadTitles?: ReadonlyMap<string, string> | null;
        resolvePage?: MemoryEntityResolver;
        resolveThread?: MemoryEntityResolver;
        onOpenPage?: (id: string) => void;
        onOpenThread?: (id: string) => void;
    }

    let { event, pageTitles, threadTitles, resolvePage, resolveThread, onOpenPage, onOpenThread }: Props = $props();

    const text = language.structuredMemory.log;
    const receiptText = language.structuredMemory.receipt;
    const headings = language.structuredMemory.pages.headings;
    const threadStates = language.structuredMemory.threads.states;

    function entity(id: string, kind: "page" | "thread"): MemoryEntityLabel {
        const resolve = kind === "page" ? resolvePage : resolveThread;
        if (resolve) return resolve(id);
        const title = (kind === "page" ? pageTitles : threadTitles)?.get(id);
        return title === undefined ? memoryEntityLabel(id, kind) : { label: title, id, linkable: true };
    }
</script>

{#snippet entityLink(reference: string, kind: "page" | "thread")}
    {@const { label, id, linkable, title } = entity(reference, kind)}
    {@const open = kind === "page" ? onOpenPage : onOpenThread}
    {#if linkable && id !== undefined && open}
        <MemoryLinkButton {label} quiet onclick={() => open(id)} />
    {:else}
        <span {title}>{label}</span>
    {/if}
{/snippet}

{#snippet pages(ids: string[])}
    {#each ids as id, i}
        {i === 0 ? "" : ", "}{@render entityLink(id, "page")}
    {/each}
{/snippet}

{#snippet quote(quoted: string, unverified: boolean)}
    {#if quoted !== ""}
        <blockquote
            class="pl-2 border-l-2 whitespace-pre-wrap break-words border-darkborderc text-textcolor2"
            data-memory-quote={unverified ? "unverified" : undefined}
        >
            {quoted}
            {#if unverified}
                <span class="text-draculared">({receiptText.unverified})</span>
            {/if}
        </blockquote>
    {/if}
{/snippet}

{#if event.stateChanges.length > 0}
    <h3 class="font-semibold">{text.stateChanges}</h3>
    {#each event.stateChanges as change}
        <p>
            {@render entityLink(
                change.pageId,
                "page",
            )}{` / ${codeText(headings, change.section)}: ${change.before} → ${change.after}`}
        </p>
        {@render quote(change.quote, change.unverified)}
    {/each}
{/if}
{#if event.knowledge.length > 0}
    <h3 class="font-semibold">{text.knowledge}</h3>
    {#each event.knowledge as item}
        <p>{@render entityLink(item.pageId, "page")}{` (${codeText(text.stances, item.stance)}): ${item.fact}`}</p>
        {#if item.visibility === "secret" || item.knowers.length > 0}
            <span class="self-start rounded-sm bg-darkbutton px-1.5 text-xs text-textcolor2">{text.secret}</span>
        {/if}
        {#if item.subjectPageId}
            <p>{text.about}: {@render entityLink(item.subjectPageId, "page")}</p>
        {/if}
        {#if item.knowers.length > 0}
            <p>{text.knowers}: {@render pages(item.knowers)}</p>
        {/if}
        {@render quote(item.quote, item.unverified)}
    {/each}
{/if}
{#if event.relationshipShifts.length > 0}
    <h3 class="font-semibold">{text.relationshipShifts}</h3>
    {#each event.relationshipShifts as shift}
        <p>
            {@render entityLink(shift.from, "page")}{" → "}{@render entityLink(
                shift.to,
                "page",
            )}{`: ${shift.direction}`}{shift.note ? ` (${shift.note})` : ""}
        </p>
    {/each}
{/if}
{#if event.threads.added.length + event.threads.closed.length + event.threads.moved.length > 0}
    <h3 class="font-semibold">{text.threads}</h3>
    {#each event.threads.added as thread}
        <p>
            {text.threadAdded}: {thread.title}{#if thread.who.length > 0}{" ("}{@render pages(thread.who)}{")"}{/if}
        </p>
    {/each}
    {#each event.threads.closed as thread}
        <p>{text.threadClosed}: {@render entityLink(thread, "thread")}</p>
    {/each}
    {#each event.threads.moved as move}
        <p>{@render entityLink(move.threadId, "thread")}{` → ${codeText(threadStates, move.to)}`}</p>
    {/each}
{/if}
