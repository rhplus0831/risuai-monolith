<script lang="ts">
    import { ChevronDownIcon, ChevronRightIcon, PlusIcon } from "@lucide/svelte";
    import { language } from "src/lang";
    import { alertConfirm } from "src/ts/alert";
    import { credentialsUsing, type CredentialUsage } from "src/ts/model/credentials";
    import { characterList, findCharacter, updateCharacter } from "src/ts/storage/characterStore.svelte";
    import {
        addCredential,
        updateCredential,
        deleteCredential,
        setProfileCredential,
    } from "src/ts/storage/collectionStore.svelte";
    import { secretStatus, setSecret } from "src/ts/storage/llmSecrets.svelte";
    import { settings } from "src/ts/storage/settingsViews.svelte";
    import { CREDENTIAL_TYPES, type CredentialType } from "../../../../shared/database.ts";
    import Button from "src/lib/UI/GUI/Button.svelte";
    import TextInput from "src/lib/UI/GUI/TextInput.svelte";
    import SelectInput from "src/lib/UI/GUI/SelectInput.svelte";
    import OptionInput from "src/lib/UI/GUI/OptionInput.svelte";
    import SecretInput from "src/lib/UI/GUI/SecretInput.svelte";
    import ModelMenuTabs from "./Model/ModelMenuTabs.svelte";
    import ProviderDefaultKeys from "./Model/ProviderDefaultKeys.svelte";
    import { tick } from "svelte";

    /**
     * The Model menu's API Keys tab (`API_KEYS_SETTINGS_MENU`). It hosts `Model/ProviderDefaultKeys.svelte` (the flat
     * provider defaults), then the named keys (`settings.credentials`, written through `collectionStore.svelte.ts`) in
     * expandable summary rows with a separate collapsible creation form that can optionally write the initial secret in
     * one step through `setSecret`. Key values remain write-only through `SecretInput`, and deleting confirms with every
     * profile and character naming the key (`src/ts/model/credentials.ts` `credentialsUsing`, unused profiles and
     * disabled TTS bindings included). The bindings list shows every model profile and character TTS binding with a
     * `credentialId`, highlights missing keys, and removes bindings back to the default.
     */

    type BindingEntry = CredentialUsage & { credentialId: string };

    let addFormOpen = $state(false);
    let name = $state("");
    let type = $state<CredentialType>("openai");
    let clientEmail = $state("");
    let projectId = $state("");
    let secretValue = $state("");
    let expandedIds = $state<string[]>([]);
    let keyList: HTMLDivElement;

    const credentials = $derived(settings.credentials ?? []);
    const bindings = $derived<BindingEntry[]>([
        ...(settings.modelProfiles ?? [])
            .filter((profile) => profile.credentialId !== undefined)
            .map((profile) => ({
                kind: "modelProfile" as const,
                id: profile.id,
                name: profile.name,
                credentialId: profile.credentialId!,
            })),
        ...characterList()
            .filter((character) => Boolean(character.oaiTTSConfig?.credentialId))
            .map((character) => ({
                kind: "character" as const,
                id: character.chaId,
                name: character.name,
                credentialId: character.oaiTTSConfig!.credentialId!,
            })),
    ]);
    const usagesByCredential = $derived.by(() => {
        const grouped = new Map<string, BindingEntry[]>();
        for (const binding of bindings) {
            const list = grouped.get(binding.credentialId);
            if (list) list.push(binding);
            else grouped.set(binding.credentialId, [binding]);
        }
        return grouped;
    });

    function keyName(id: string) {
        const record = credentials.find((credential) => credential.id === id);
        return record ? record.name || language.sharedApiKeys.unnamedKey : language.sharedApiKeys.missingKey;
    }

    function isMissingKey(id: string) {
        return !credentials.some((credential) => credential.id === id);
    }

    function toggle(id: string) {
        expandedIds = expandedIds.includes(id) ? expandedIds.filter((entry) => entry !== id) : [...expandedIds, id];
    }

    async function openAddForm() {
        addFormOpen = true;
        await tick();
        document.getElementById("new-credential-name")?.focus();
    }

    function closeAddForm() {
        addFormOpen = false;
        name = "";
        type = "openai";
        clientEmail = "";
        projectId = "";
        secretValue = "";
    }

    function usesOf(id: string) {
        return credentialsUsing(id)
            .map((use) => language.sharedApiKeys.usageLabel(language.sharedApiKeys.usageKinds[use.kind], use.name))
            .join("\n");
    }

    async function removeKey(id: string, keyLabel: string) {
        if (
            await alertConfirm(
                language.sharedApiKeys.deleteConfirm(keyLabel || language.sharedApiKeys.unnamedKey, usesOf(id)),
            )
        ) {
            deleteCredential(id);
            expandedIds = expandedIds.filter((entry) => entry !== id);
        }
    }

    async function addKey(event?: Event) {
        event?.preventDefault();
        if (!name.trim()) return;
        const initialSecret = secretValue;
        const id = addCredential({ name: name.trim(), type, ...(type === "vertex" ? { clientEmail, projectId } : {}) });
        if (initialSecret !== "") {
            setSecret({ kind: "entry", field: "credentials", id }, initialSecret);
        }
        closeAddForm();
        if (initialSecret === "") {
            expandedIds = expandedIds.includes(id) ? expandedIds : [...expandedIds, id];
        }
        await tick();
        const row = keyList?.querySelector<HTMLElement>(`[data-credential-id="${id}"]`);
        row?.scrollIntoView({ block: "nearest" });
        if (initialSecret === "") {
            row?.querySelector<HTMLInputElement>('input[type="password"]')?.focus({ preventScroll: true });
        }
    }

    function removeBinding(binding: CredentialUsage) {
        if (binding.kind === "modelProfile") {
            setProfileCredential(binding.id, null);
            return;
        }
        const character = findCharacter(binding.id);
        if (character?.oaiTTSConfig) {
            const { credentialId: _removed, ...rest } = character.oaiTTSConfig;
            updateCharacter(binding.id, { oaiTTSConfig: rest });
        }
    }
</script>

<ModelMenuTabs />
<p class="text-textcolor2 text-xs mb-4">{language.sharedApiKeys.description}</p>

<ProviderDefaultKeys />

<div class="flex flex-wrap items-center justify-between gap-2 mb-3">
    <h3 class="text-lg font-bold">{language.sharedApiKeys.namedKeys}</h3>
    {#if !addFormOpen}
        <Button type="button" size="sm" onclick={openAddForm}>
            <span class="inline-flex items-center gap-1">
                <PlusIcon size={16} />
                {language.sharedApiKeys.addKey}
            </span>
        </Button>
    {/if}
</div>

{#if addFormOpen}
    <form
        class="flex flex-col gap-2 min-w-0 p-3 mb-4 border border-selected bg-darkbg/60 rounded-md"
        onsubmit={addKey}
        data-add-credential-form
    >
        <h4 class="text-sm font-semibold">{language.sharedApiKeys.newKeyHeading}</h4>
        <label for="new-credential-name" class="text-sm">{language.name}</label>
        <TextInput id="new-credential-name" size="sm" fullwidth bind:value={name} />
        <label for="new-credential-type" class="text-sm">{language.type}</label>
        <SelectInput
            id="new-credential-type"
            size="sm"
            className="w-full min-w-0"
            bind:value={() => type, (value) => (type = value as CredentialType)}
        >
            {#each CREDENTIAL_TYPES as keyType}
                <OptionInput value={keyType}>{language.sharedApiKeys.types[keyType]}</OptionInput>
            {/each}
        </SelectInput>
        {#if type === "vertex"}
            <label for="new-credential-email" class="text-sm">{language.sharedApiKeys.clientEmail}</label>
            <TextInput id="new-credential-email" size="sm" fullwidth bind:value={clientEmail} />
            <label for="new-credential-project" class="text-sm">{language.sharedApiKeys.projectId}</label>
            <TextInput id="new-credential-project" size="sm" fullwidth bind:value={projectId} />
            <p class="text-textcolor2 text-xs">{language.sharedApiKeys.projectIdHint}</p>
        {/if}
        <label for="new-credential-secret" class="text-sm"
            >{type === "vertex" ? language.sharedApiKeys.privateKey : language.apiKey}</label
        >
        {#if type === "bedrock"}
            <p class="text-textcolor2 text-xs">{language.sharedApiKeys.bedrockHint}</p>
        {/if}
        <TextInput
            id="new-credential-secret"
            size="sm"
            hideText
            fullwidth
            bind:value={secretValue}
            placeholder={language.sharedApiKeys.secretOptionalPlaceholder}
        />
        <div class="flex flex-wrap items-center justify-end gap-2 mt-2">
            <Button type="button" size="sm" styled="outlined" onclick={closeAddForm}>{language.cancel}</Button>
            <Button type="submit" size="sm" disabled={!name.trim()}>{language.sharedApiKeys.addKey}</Button>
        </div>
    </form>
{/if}

<div class="flex flex-col gap-2 min-w-0" bind:this={keyList}>
    {#each credentials as credential (credential.id)}
        {@const expanded = expandedIds.includes(credential.id)}
        {@const status = secretStatus({ kind: "entry", field: "credentials", id: credential.id })}
        {@const uses = usagesByCredential.get(credential.id) ?? []}
        <div class="flex flex-col min-w-0 border border-darkborderc rounded-md" data-credential-id={credential.id}>
            <button
                type="button"
                class="flex flex-wrap items-center gap-2 p-3 text-left rounded-md hover:bg-selected cursor-pointer min-w-0"
                aria-expanded={expanded}
                aria-controls={`credential-fields-${credential.id}`}
                onclick={() => toggle(credential.id)}
            >
                <span class="flex items-center gap-2 min-w-0 grow basis-40">
                    {#if expanded}
                        <ChevronDownIcon size={18} class="shrink-0" />
                    {:else}
                        <ChevronRightIcon size={18} class="shrink-0" />
                    {/if}
                    <span
                        class="font-medium min-w-0 break-words"
                        class:text-textcolor2={!credential.name}
                        class:italic={!credential.name}
                    >
                        {credential.name || language.sharedApiKeys.unnamedKey}
                    </span>
                </span>
                <span class="flex flex-wrap items-center gap-1.5 shrink-0">
                    <span class="rounded-sm border border-darkborderc px-2 py-0.5 text-xs text-textcolor2">
                        {language.sharedApiKeys.types[credential.type]}
                    </span>
                    <span
                        class="rounded-sm border px-2 py-0.5 text-xs"
                        class:border-darkborderc={status.set}
                        class:text-textcolor2={status.set}
                        class:border-draculared={!status.set}
                        class:text-draculared={!status.set}
                    >
                        {#if status.set}
                            {language.secretSet}{status.hint ? ` (…${status.hint})` : ""}
                        {:else}
                            {language.secretNotSet}
                        {/if}
                        {#if status.pending}
                            · {language.secretSaving}
                        {/if}
                    </span>
                    {#if uses.length > 0}
                        <span class="rounded-sm border border-darkborderc px-2 py-0.5 text-xs text-textcolor2">
                            {language.sharedApiKeys.usageCount(uses.length)}
                        </span>
                    {/if}
                </span>
            </button>
            {#if expanded}
                <div
                    id={`credential-fields-${credential.id}`}
                    class="flex flex-col gap-2 min-w-0 border-t border-darkborderc p-3"
                >
                    <label for={`credential-name-${credential.id}`} class="text-sm">{language.name}</label>
                    <TextInput
                        id={`credential-name-${credential.id}`}
                        size="sm"
                        fullwidth
                        bind:value={() => credential.name, (value) => updateCredential(credential.id, { name: value })}
                    />
                    {#if credential.type === "vertex"}
                        <label for={`credential-email-${credential.id}`} class="text-sm"
                            >{language.sharedApiKeys.clientEmail}</label
                        >
                        <TextInput
                            id={`credential-email-${credential.id}`}
                            size="sm"
                            fullwidth
                            bind:value={
                                () => credential.clientEmail ?? "",
                                (value) => updateCredential(credential.id, { clientEmail: value })
                            }
                        />
                        <label for={`credential-project-${credential.id}`} class="text-sm"
                            >{language.sharedApiKeys.projectId}</label
                        >
                        <TextInput
                            id={`credential-project-${credential.id}`}
                            size="sm"
                            fullwidth
                            bind:value={
                                () => credential.projectId ?? "",
                                (value) => updateCredential(credential.id, { projectId: value })
                            }
                        />
                        <p class="text-textcolor2 text-xs">{language.sharedApiKeys.projectIdHint}</p>
                    {/if}
                    <span class="text-sm"
                        >{credential.type === "vertex" ? language.sharedApiKeys.privateKey : language.apiKey}</span
                    >
                    {#if credential.type === "bedrock"}
                        <p class="text-textcolor2 text-xs">{language.sharedApiKeys.bedrockHint}</p>
                    {/if}
                    <SecretInput
                        path={{ kind: "entry", field: "credentials", id: credential.id }}
                        uses={() => usesOf(credential.id)}
                    />
                    {#if uses.length > 0}
                        <div class="flex flex-col gap-1.5 pt-2 mt-1 border-t border-darkborderc/50">
                            <span class="text-textcolor2 text-xs">{language.sharedApiKeys.usedBy}</span>
                            {#each uses as usage (`${usage.kind}:${usage.id}`)}
                                <div class="flex flex-wrap items-center justify-between gap-2 text-sm">
                                    <span class="min-w-0 break-words">
                                        <span class="text-textcolor2 text-xs mr-1.5"
                                            >{language.sharedApiKeys.usageKinds[usage.kind]}</span
                                        >{usage.name}
                                    </span>
                                    <Button
                                        type="button"
                                        size="sm"
                                        styled="outlined"
                                        onclick={() => removeBinding(usage)}
                                        >{language.sharedApiKeys.removeBinding}</Button
                                    >
                                </div>
                            {/each}
                        </div>
                    {/if}
                    <div class="flex justify-end pt-2 mt-1 border-t border-darkborderc/50">
                        <Button
                            type="button"
                            size="sm"
                            styled="danger"
                            onclick={() => removeKey(credential.id, credential.name)}
                            >{language.sharedApiKeys.deleteKey}</Button
                        >
                    </div>
                </div>
            {/if}
        </div>
    {:else}
        <p class="text-textcolor2 text-xs">{language.sharedApiKeys.noKeys}</p>
    {/each}
</div>

<h3 class="text-lg font-bold mt-6 mb-2">{language.sharedApiKeys.bindings}</h3>
<div class="flex flex-col gap-2 min-w-0" data-key-bindings>
    {#each bindings as binding (`${binding.kind}:${binding.id}`)}
        {@const missing = isMissingKey(binding.credentialId)}
        <div
            class="flex flex-wrap items-center gap-2 p-3 border rounded-md"
            class:border-darkborderc={!missing}
            class:border-draculared={missing}
        >
            <div class="flex-1 min-w-0 basis-40 break-words">
                <p class="text-textcolor2 text-xs">{language.sharedApiKeys.usageKinds[binding.kind]}</p>
                <p>{binding.name}</p>
                <p class="text-sm" class:text-draculared={missing}>
                    {keyName(binding.credentialId)}
                </p>
            </div>
            <Button type="button" size="sm" styled="outlined" onclick={() => removeBinding(binding)}
                >{language.sharedApiKeys.removeBinding}</Button
            >
        </div>
    {:else}
        <p class="text-textcolor2 text-xs">{language.sharedApiKeys.noBindings}</p>
    {/each}
</div>
