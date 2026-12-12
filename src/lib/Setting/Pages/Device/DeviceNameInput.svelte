<script lang="ts">
    import { onDestroy } from "svelte";
    import { language } from "src/lang";
    import { clientName } from "src/ts/network/handoff";

    // One name per browser: the feed registers it for both job handoff and remote host mode, and a
    // sending device remembers its host by this name.
    // A newer name from another tab replaces a pending local edit.
    let name = $derived($clientName);
    let pending: ReturnType<typeof setTimeout> | undefined;

    function commitName() {
        if (pending === undefined) return;
        clearTimeout(pending);
        pending = undefined;
        $clientName = name;
    }

    onDestroy(commitName);
</script>

<svelte:window onpagehide={commitName} />

<label class="flex flex-col gap-1 mt-4 text-textcolor">
    <span>{language.deviceLink.name}</span>
    <input
        type="text"
        maxlength="64"
        bind:value={name}
        oninput={() => {
            clearTimeout(pending);
            pending = setTimeout(commitName, 300);
        }}
        onchange={commitName}
        class="bg-darkbg text-textcolor border border-darkborderc rounded-md px-3 py-2"
    />
    <span class="text-xs text-textcolor2">{language.deviceLink.nameHelp}</span>
</label>
