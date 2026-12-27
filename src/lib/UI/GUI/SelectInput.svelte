<script lang="ts">
    import type { HTMLSelectAttributes } from "svelte/elements";

    /**
     * The `risu-select` class draws the chevron and reserves its padding. Read missing values as null
     * because Svelte initializes an undefined binding from the first selected option on mount.
     */

    interface Props extends Omit<HTMLSelectAttributes, "value" | "size" | "children" | "onchange"> {
        value: string | number;
        className?: string;
        size?: "sm" | "md" | "lg" | "xl";
        children?: import("svelte").Snippet;
        onchange?: (
            event: Event & {
                currentTarget: EventTarget & HTMLSelectElement;
            },
        ) => any;
    }

    let { value = $bindable(), className = "", size = "md", children, onchange, ...attributes }: Props = $props();
</script>

<select
    {...attributes}
    class={"risu-select risu-field border border-darkborderc focus:border-borderc rounded-md shadow-xs text-textcolor bg-transparent focus:ring-borderc focus:ring-2 focus:outline-hidden transition-colors duration-200" +
        (className ? " " + className : "")}
    class:text-sm={size === "sm"}
    class:text-md={size === "md"}
    class:text-lg={size === "lg"}
    class:text-xl={size === "xl"}
    class:px-4={size === "md"}
    class:py-2={size === "md"}
    class:px-2={size === "sm"}
    class:py-1={size === "sm"}
    class:px-6={size === "lg"}
    class:py-3={size === "lg"}
    bind:value={() => value ?? null, (next) => (value = next)}
    {onchange}
>
    {@render children?.()}
</select>
