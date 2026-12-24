<script lang="ts">
    import { language } from "src/lang";
    import { alertConfirm } from "src/ts/alert";
    import { clearSecret, secretStatus, setSecret } from "src/ts/storage/llmSecrets.svelte";
    import { encodeSecretPath, type SecretPath, type WriteOnlyKind } from "../../../../shared/llmSecrets.ts";
    import Button from "./Button.svelte";
    import TextInput from "./TextInput.svelte";

    /**
     * A write-only credential: the stored key's status (set, with its last characters when long
     * enough; not set; saving), a password field whose value replaces it on Enter or the button
     * (once: the field is emptied when the write is queued), and a clear button that asks first,
     * because the key cannot be read back. The draft belongs to `path`: it is dropped when the
     * input is moved to another target.
     */
    interface Props {
        path: SecretPath;
        kind?: WriteOnlyKind;
        size?: "sm" | "md" | "lg" | "xl";
        placeholder?: string;
        marginBottom?: boolean;
        /** What sends this key, one per line; the question before a clear lists it. */
        uses?: () => string;
        /** Called after a replacement or a clear is queued. */
        onchange?: () => void;
    }

    let {
        path,
        kind = "llmSecrets",
        size = "sm",
        placeholder = "",
        marginBottom = false,
        uses,
        onchange,
    }: Props = $props();

    let draft = $state("");
    const target = $derived(`${kind}/${encodeSecretPath(path, kind)}`);
    let draftTarget = "";
    $effect(() => {
        if (target !== draftTarget) {
            draftTarget = target;
            draft = "";
        }
    });
    const status = $derived(secretStatus(path, kind));

    function submit(event?: Event) {
        event?.preventDefault();
        if (draft === "") {
            return;
        }
        const value = draft;
        draft = "";
        setSecret(path, value, kind);
        onchange?.();
    }

    async function clear() {
        const asked = target;
        const hint = status.hint;
        if (!(await alertConfirm(language.secretClearConfirm(hint, uses?.() ?? "")))) return;
        // The yes is for the key the question named: not for another field, nor for a key another
        // device stored meanwhile. A key still being saved had no hint to name.
        if (target !== asked || !status.set || (hint && status.hint && status.hint !== hint)) return;
        draft = "";
        clearSecret(path, kind);
        onchange?.();
    }
</script>

<div class="flex flex-col" class:mb-4={marginBottom}>
    <span class="text-textcolor2 text-xs mb-1">
        {#if status.set}
            {language.secretSet}{status.hint ? ` (…${status.hint})` : ""}
        {:else}
            {language.secretNotSet}
        {/if}
        {#if status.pending}
            · {language.secretSaving}
        {/if}
    </span>
    <form class="flex flex-wrap gap-2 items-center" onsubmit={submit}>
        <TextInput {size} hideText fullwidth className="min-w-0 flex-1 basis-32" bind:value={draft} {placeholder} />
        <Button type="submit" size="sm" styled="outlined" disabled={draft === ""}
            >{status.set ? language.secretReplace : language.secretSave}</Button
        >
        {#if status.set}
            <Button type="button" size="sm" styled="outlined" className="text-draculared" onclick={clear}
                >{language.secretClear}</Button
            >
        {/if}
    </form>
</div>
