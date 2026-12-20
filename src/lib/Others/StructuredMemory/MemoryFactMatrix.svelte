<script lang="ts">
    import { LockIcon } from "@lucide/svelte";
    import { language } from "src/lang";
    import Button from "src/lib/UI/GUI/Button.svelte";
    import SegmentedControl from "src/lib/UI/GUI/SegmentedControl.svelte";
    import type { MemoryFact, MemoryFactHolder, MemoryPage } from "../../../../shared/structuredMemory.ts";

    let {
        facts,
        characters,
        stageIds,
        resetKey,
        onSelectFact,
    }: {
        facts: readonly MemoryFact[];
        characters: readonly Pick<MemoryPage, "id" | "title">[];
        stageIds: ReadonlySet<string>;
        /** Identifies the filters behind `facts`: a new value shows the first rows again, a data refresh does not. */
        resetKey: string;
        onSelectFact: (id: string) => void;
    } = $props();

    /** The rows the table renders at once, each with a cell per character; the rest wait behind "show more". */
    const MATRIX_ROWS_AT_ONCE = 50;

    const text = language.structuredMemory.facts;
    type Scope = keyof typeof text.matrix.scopes;
    const scopes = [
        { value: "relevant", label: text.matrix.scopes.relevant },
        { value: "all", label: text.matrix.scopes.all },
    ];
    let scope = $state<Scope>("relevant");
    // "Show more" assigns over the derived value until the filters or the scope change.
    let shown = $derived.by(() => {
        resetKey;
        scope;
        return MATRIX_ROWS_AT_ONCE;
    });

    const columns = $derived.by(() => {
        if (scope === "all") return characters;
        const references = new Map<string, number>();
        for (const fact of facts) {
            const ids = fact.holders.map(({ pageId }) => pageId);
            if (fact.subjectPageId) ids.push(fact.subjectPageId);
            for (const id of ids) references.set(id, (references.get(id) ?? 0) + 1);
        }
        const relevant = characters
            .filter(({ id }) => stageIds.has(id) || references.has(id))
            .sort(
                (a, b) =>
                    Number(stageIds.has(b.id)) - Number(stageIds.has(a.id)) ||
                    (references.get(b.id) ?? 0) - (references.get(a.id) ?? 0),
            );
        return relevant.length ? relevant : characters;
    });

    const stances = {
        knows: { symbol: "●", label: text.matrix.knows },
        believes: { symbol: "?", label: text.matrix.believes },
        "unaware-subject": { symbol: "✕", label: text.matrix.unawareSubject },
        unaware: { symbol: "—", label: text.matrix.unaware },
        common: { symbol: "○", label: text.matrix.common },
    };
    type Stance = keyof typeof stances;
    const legend = Object.keys(stances) as Stance[];

    function holderStances(fact: MemoryFact) {
        const holders = new Map<string, MemoryFactHolder["stance"]>();
        for (const { pageId, stance } of fact.holders) {
            if (holders.get(pageId) !== "knows") holders.set(pageId, stance);
        }
        return holders;
    }

    function defaultStance(fact: MemoryFact, id: string): Stance {
        if (fact.visibility === "common") return "common";
        return fact.subjectPageId === id ? "unaware-subject" : "unaware";
    }
</script>

{#snippet stanceLabel(stance: Stance, hideLabel = false)}
    <span class="whitespace-nowrap" class:text-warning-500={stance === "unaware-subject"}>
        <span aria-hidden="true">{stances[stance].symbol}</span>
        <span class:sr-only={hideLabel}>{stances[stance].label}</span>
    </span>
{/snippet}

<div class="flex min-w-0 flex-col gap-2" data-memory-fact-matrix>
    <div class="max-w-full overflow-x-auto" data-memory-fact-matrix-scope={scope}>
        <SegmentedControl
            bind:value={() => scope, (value) => (scope = value as Scope)}
            options={scopes}
            size="sm"
            margin={false}
            label={text.matrix.scopeLabel}
        />
    </div>
    {#if characters.length === 0}
        <p class="text-textcolor2">{text.matrix.empty}</p>
    {:else}
        <div class="flex flex-wrap gap-x-3 gap-y-1 text-xs text-textcolor2">
            {#each legend as stance (stance)}
                {@render stanceLabel(stance)}
            {/each}
        </div>
        <div class="overflow-x-auto rounded-md border border-darkborderc">
            <table class="min-w-full border-separate border-spacing-0 text-xs" aria-label={text.views.matrix}>
                <thead>
                    <tr class="bg-darkbutton">
                        <th scope="col" class="sticky left-0 z-10 border-r border-darkborderc bg-darkbg p-2 text-left">
                            {text.fact}
                        </th>
                        {#each columns as character (character.id)}
                            <th
                                scope="col"
                                class="min-w-24 px-2 py-1 text-left"
                                class:bg-selected={stageIds.has(character.id)}
                            >
                                {character.title}
                                {#if stageIds.has(character.id)}
                                    <span class="sr-only"> ({language.structuredMemory.pages.types.scene})</span>
                                {/if}
                            </th>
                        {/each}
                    </tr>
                </thead>
                <tbody>
                    {#each facts.slice(0, shown) as fact (fact.id)}
                        {@const holders = holderStances(fact)}
                        <tr>
                            <th
                                scope="row"
                                class="sticky left-0 z-10 border-t border-r border-darkborderc bg-darkbg text-left align-top font-medium"
                            >
                                <button
                                    type="button"
                                    class="flex w-36 items-start gap-1 p-2 text-left text-textcolor hover:bg-selected sm:w-52"
                                    title={text.matrix.openRow}
                                    onclick={() => onSelectFact(fact.id)}
                                >
                                    {#if fact.visibility === "secret"}
                                        <LockIcon size={12} class="mt-0.5 shrink-0" aria-hidden="true" />
                                        <span class="sr-only">{text.visibilities.secret}</span>
                                    {/if}
                                    <span class="min-w-0 whitespace-pre-wrap break-words">{fact.fact}</span>
                                </button>
                            </th>
                            {#each columns as character (character.id)}
                                {@const stance = holders.get(character.id) ?? defaultStance(fact, character.id)}
                                <td
                                    class="border-t border-darkborderc p-2 align-top text-textcolor2"
                                    data-memory-fact-cell={`${fact.id}:${character.id}`}
                                    data-stance={stance}
                                >
                                    {@render stanceLabel(stance, stance === "unaware")}
                                </td>
                            {/each}
                        </tr>
                    {:else}
                        <tr>
                            <td colspan={columns.length + 1} class="border-t border-darkborderc p-2 text-textcolor2">
                                {text.emptyFilter}
                            </td>
                        </tr>
                    {/each}
                </tbody>
            </table>
        </div>
        {#if facts.length > shown}
            <Button size="sm" styled="outlined" className="self-start" onclick={() => (shown += MATRIX_ROWS_AT_ONCE)}
                >{language.structuredMemory.panel.showMore(facts.length - shown)}</Button
            >
        {/if}
    {/if}
</div>
