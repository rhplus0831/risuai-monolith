<script lang="ts">
    import { ChevronDownIcon, ChevronRightIcon, EyeOffIcon, LockIcon } from "@lucide/svelte";
    import { language } from "src/lang";
    import type { MemoryFactPeopleGroups } from "src/ts/process/structuredMemory.svelte";

    let { people, value = $bindable("") }: { people: MemoryFactPeopleGroups; value?: string } = $props();
    const text = language.structuredMemory.facts;
    let folded = $state({ others: true, without: true });
</script>

{#snippet person(id: string, title: string, facts: number, secrets: number, unawareSecrets = 0)}
    <button
        type="button"
        class="flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1 text-left transition-colors hover:bg-selected"
        class:bg-selected={value === id}
        aria-current={value === id ? "true" : undefined}
        data-memory-fact-person={id}
        onclick={() => (value = id)}
    >
        <span class="min-w-0 flex-1 break-words">{title}</span>
        <span class="shrink-0 text-xs tabular-nums text-textcolor2" aria-hidden="true">{facts}</span>
        <span class="sr-only">{text.factCount(facts)}</span>
        {#if secrets > 0 || id === ""}
            <span
                class="inline-flex shrink-0 items-center gap-1 text-xs tabular-nums text-textcolor2"
                aria-hidden="true"
            >
                <LockIcon size={12} aria-hidden="true" />{secrets}
            </span>
            <span class="sr-only">, {text.secretCount(secrets)}</span>
        {/if}
        {#if id !== "" && unawareSecrets > 0}
            <span
                class="inline-flex shrink-0 items-center gap-1 text-xs tabular-nums text-warning-500"
                data-memory-fact-person-unaware
                aria-hidden="true"
            >
                <EyeOffIcon size={12} aria-hidden="true" />{unawareSecrets}
            </span>
            <span class="sr-only">, {text.unawareSecretCount(unawareSecrets)}</span>
        {/if}
    </button>
{/snippet}

<div class="flex min-w-0 flex-col gap-0.5" data-memory-fact-people>
    {@render person("", text.filters.all, people.all.facts, people.all.secrets)}
    {#each people.characters as row (row.id)}
        {@render person(row.id, row.title, row.facts, row.secrets, row.unawareSecrets)}
    {/each}
    {#each ["others", "without"] as const as group (group)}
        {@const rows = people[group]}
        {@const open = !folded[group] || rows.some(({ id }) => id === value)}
        {#if rows.length}
            <button
                type="button"
                class="mt-2 flex w-full min-w-0 items-center gap-1 rounded-md px-2 py-1 text-left text-xs text-textcolor2 transition-colors hover:bg-selected hover:text-textcolor"
                aria-expanded={open}
                data-memory-fact-people-group={group}
                onclick={() => (folded[group] = open)}
            >
                {#if open}<ChevronDownIcon size={12} class="shrink-0" aria-hidden="true" />
                {:else}<ChevronRightIcon size={12} class="shrink-0" aria-hidden="true" />{/if}
                <span class="min-w-0 break-words">{text.peopleGroups[group]}</span>
                <span class="ml-auto shrink-0 tabular-nums">{rows.length}</span>
            </button>
            {#if open}
                {#each rows as row (row.id)}
                    {@render person(row.id, row.title, row.facts, row.secrets, row.unawareSecrets)}
                {/each}
            {/if}
        {/if}
    {/each}
</div>
