<script lang="ts">
    import { settings } from "src/ts/storage/settingsViews.svelte";
    import {
        PlusIcon,
        TrashIcon,
        LinkIcon,
        CodeXmlIcon,
        PowerIcon,
        PowerOffIcon,
        FolderPlusIcon,
        FolderInputIcon,
        PencilIcon,
        ArrowUpDownIcon,
    } from "@lucide/svelte";
    import { language } from "src/lang";
    import { alertConfirm, alertConfirmWithCheckbox, alertError, alertInput, alertSelect } from "src/ts/alert";
    import { notePluginArgumentsChanged } from "src/ts/plugins/pluginArgumentRevision";

    import { hotReloading } from "src/ts/stores.svelte";
    import {
        checkPluginUpdate,
        importPlugin,
        loadPlugins,
        reloadPluginsWhenIdle,
        updatePlugin,
    } from "src/ts/plugins/plugins.svelte";
    import TextInput from "src/lib/UI/GUI/TextInput.svelte";
    import NumberInput from "src/lib/UI/GUI/NumberInput.svelte";
    import SelectInput from "src/lib/UI/GUI/SelectInput.svelte";
    import OptionInput from "src/lib/UI/GUI/OptionInput.svelte";
    import CheckInput from "src/lib/UI/GUI/CheckInput.svelte";
    import TextAreaInput from "src/lib/UI/GUI/TextAreaInput.svelte";
    import { hotReloadPluginFiles } from "src/ts/plugins/apiV3/developMode";
    import { safeBootOff } from "src/ts/safeBoot";
    import { textInQuestion } from "src/ts/plugins/apiV3/permissionIdentity";
    import { resetPluginPermissions, reviewPluginPermissions } from "src/ts/plugins/apiV3/runtime";
    import {
        allowPluginPrivateNetwork,
        onPluginPrivateNetworkChange,
        setAllowPluginPrivateNetwork,
    } from "src/ts/plugins/apiV3/permissionStore";
    import PluginDataSettings from "./PluginDataSettings.svelte";
    import PluginOrderModal from "src/lib/Others/PluginOrderModal.svelte";
    import { uninstallPluginWithStorage } from "src/ts/storage/resourceSync.svelte";
    import { deleteOwnedPluginStorage } from "src/ts/storage/pluginStorageStore.svelte";
    import { recordValueIdentity } from "src/ts/storage/records.svelte";
    import type { RisuPlugin } from "src/ts/plugins/plugins.svelte";
    import { generationClientId } from "src/ts/network/generationJobs";
    import { connectedClients, hostTargets } from "src/ts/network/handoff";
    import { hostReloadPending, requestHostReload } from "src/ts/network/remoteHost";
    import {
        KNOWN_INSTANCE_LOCAL_KEYS,
        PLUGIN_COMPLETION_QUIET_SECONDS,
        pluginCompletionQuietMs,
        pluginAllowsLegacyUnsafeWrites,
        pluginArgumentValue,
        pluginInstanceLocalKeys,
        pluginNeededForAuxRequests,
    } from "../../../../shared/plugins.ts";
    import {
        loadPluginForNow,
        onDeviceListChangedElsewhere,
        onWithheldChange,
        pluginOffHere,
        pluginWithheld,
        setPluginOffHere,
        withheldPluginNames,
        withheldPlugins,
    } from "src/ts/plugins/devicePlugins";
    import { SvelteMap, SvelteSet } from "svelte/reactivity";
    import { onDestroy, untrack } from "svelte";
    import { useEditorDraftScope } from "src/ts/gui/editorDrafts.svelte";
    import { isFolderFolded, setFolderFolded } from "src/ts/gui/itemFolderFold.svelte";
    import {
        addItemFolder,
        dropItemFromFolders,
        moveItemToFolder,
        removeItemFolder,
        renameItemFolder,
    } from "src/ts/storage/collectionStore.svelte";
    import ModuleFolderRow from "./Module/ModuleFolderRow.svelte";
    import { choiceForAnswer, folderChoices, folderDisplayName } from "./Module/moduleCatalog";
    import { folderEnableAction, pluginCatalog, type PluginCatalogRow } from "./pluginCatalog";

    /**
     * Edits the persisted plugin list and arguments. Legacy entries stay visible with the
     * "Unsupported API" badge; only API `3.0` loads through `src/ts/plugins/plugins.svelte.ts`.
     * During safe boot, toggling, removing, and importing still save, but `loadPlugins` starts no
     * sandbox. Custom links accept only HTTP/HTTPS and open without access to the opener.
     */

    const pluginsOff = safeBootOff("plugins");
    const showParams = new SvelteSet<symbol>();
    let showPluginData = $state(false);
    let showOrder = $state(false);
    let changingPermissions = $state(false);
    let privateNetworkAllowed = $state(allowPluginPrivateNetwork());
    let savingPrivateNetwork = $state(false);
    const stopPrivateNetworkWatch = onPluginPrivateNetworkChange((allowed) => {
        privateNetworkAllowed = allowed;
    });
    async function togglePluginPrivateNetwork(enabled: boolean) {
        if (savingPrivateNetwork || enabled === privateNetworkAllowed) return;
        savingPrivateNetwork = true;
        try {
            await setAllowPluginPrivateNetwork(enabled);
        } catch (error) {
            alertError(language.pluginAllowPrivateNetworkSaveError.replace("{error}", String(error)));
        } finally {
            privateNetworkAllowed = allowPluginPrivateNetwork();
            savingPrivateNetwork = false;
        }
    }
    const selfId = generationClientId();
    const hosts = $derived(hostTargets($connectedClients, selfId));
    const folders = $derived(settings.pluginFolders ?? []);
    const plugins = $derived(
        (settings.plugins ?? []).map((plugin) => ({ plugin, identity: recordValueIdentity(plugin) })),
    );
    const catalog = $derived(pluginCatalog(plugins, folders));

    function toggleParams(row: symbol) {
        if (!showParams.delete(row)) showParams.add(row);
    }

    function toggleFolder(folderId: string) {
        setFolderFolded(
            "pluginFolders",
            folderId,
            !isFolderFolded("pluginFolders", folderId),
            folders.map((folder) => folder.id),
        );
    }

    async function newFolder() {
        const name = (await alertInput(language.itemFolders.folderName)).trim();
        if (name) addItemFolder("pluginFolders", name);
    }

    async function renameFolder(folderId: string, currentName: string) {
        const name = (await alertInput(language.itemFolders.rename, [], currentName)).trim();
        if (name) renameItemFolder("pluginFolders", folderId, name);
    }

    async function deleteFolder(folderId: string) {
        if (await alertConfirm(language.itemFolders.deleteConfirm)) {
            removeItemFolder("pluginFolders", folderId);
            setFolderFolded(
                "pluginFolders",
                folderId,
                false,
                folders.map((folder) => folder.id),
            );
        }
    }

    async function movePluginToFolder(target: PluginRowTarget) {
        const choices = folderChoices(folders, language.itemFolders.unnamed, language.itemFolders.noFolder);
        const answer = await alertSelect(
            choices.map((choice) => choice.label),
            language.itemFolders.moveToWhich,
        );
        const choice = choiceForAnswer(choices, answer);
        if (choice && resolvePlugin(target)) moveItemToFolder("pluginFolders", target.name, choice.id);
    }

    function switchFolderPlugins(items: readonly PluginCatalogRow[], enable: boolean) {
        for (const { plugin } of items) {
            if (Boolean(plugin.enabled) !== enable) plugin.enabled = enable;
        }
        void loadPlugins();
    }

    /** Restarts the plugins at their next idle moment so a changed option applies; its outcome is not shown. */
    function requestPluginReload() {
        void reloadPluginsWhenIdle().catch(() => {});
    }

    function reportPluginReloadError(error: unknown) {
        alertError(language.pluginReloadError.replace("{error}", String(error)));
    }

    function reportPluginPermissionResetError(error: unknown) {
        alertError(language.pluginPermissionResetError.replace("{error}", String(error)));
    }

    type PluginRowTarget = { name: string; row: symbol };
    type PluginFieldContext = PluginRowTarget & { field: string; id: string };
    function resolvePlugin(target: PluginRowTarget) {
        return settings.plugins?.find(
            (entry) => entry.name === target.name && recordValueIdentity(entry) === target.row,
        );
    }
    function updatePluginRow(target: PluginRowTarget, edit: (plugin: RisuPlugin) => void) {
        const plugin = resolvePlugin(target);
        if (plugin) edit(plugin);
    }
    function writeArgument(target: PluginRowTarget, arg: string, value: string | number) {
        updatePluginRow(target, (plugin) => {
            if (Object.is(pluginArgumentValue(plugin, arg), value)) return;
            plugin.realArg ??= {};
            plugin.realArg[arg] = value;
            notePluginArgumentsChanged();
        });
    }

    const popupEditorContexts = new Map<symbol, Map<string, PluginFieldContext>>();
    let nextFieldId = 0;
    function pluginFieldContext(plugin: PluginRowTarget, field: string): PluginFieldContext {
        const row = plugin.row;
        let fields = popupEditorContexts.get(row);
        if (!fields) popupEditorContexts.set(row, (fields = new Map()));
        let context = fields.get(field);
        if (!context || context.name !== plugin.name) {
            context = { name: plugin.name, row, field, id: `plugin-instance-local-keys-${++nextFieldId}` };
            fields.set(field, context);
        }
        return context;
    }

    const draftScope = useEditorDraftScope();
    const instanceKeyDrafts = new SvelteMap<symbol, string>();
    const keyDraftSlots = new Map<
        symbol,
        {
            target: PluginRowTarget;
            slot: ReturnType<typeof draftScope.register<string>>;
        }
    >();
    function editInstanceKeys(target: PluginRowTarget, text: string) {
        if (!keyDraftSlots.has(target.row)) {
            const plugin = resolvePlugin(target);
            if (!plugin) return;
            const base = pluginInstanceLocalKeys(plugin).join("\n");
            const slot = draftScope.register(() => ({
                identity: { owner: "plugin", lifetime: target, field: "instanceLocalKeys" },
                label: `${target.name}: ${language.pluginInstanceLocalKeys}`,
                base,
                value: instanceKeyDrafts.get(target.row) ?? base,
                mayHoldKey: true,
            }));
            keyDraftSlots.set(target.row, { target, slot });
        }
        instanceKeyDrafts.set(target.row, text);
        keyDraftSlots.get(target.row)!.slot.sync();
    }
    function finishInstanceKeys(target: PluginRowTarget, text: string) {
        editInstanceKeys(target, text);
        const draft = keyDraftSlots.get(target.row);
        if (!writeInstanceLocalKeys(target, parseInstanceLocalKeys(text))) {
            draft?.slot.preserve(true);
            return;
        }
        draft?.slot.discard();
        draft?.slot.dispose();
        keyDraftSlots.delete(target.row);
        instanceKeyDrafts.delete(target.row);
    }
    $effect.pre(() => {
        const rows = new Map(plugins.map(({ plugin, identity }) => [identity, plugin.name]));
        untrack(() => {
            for (const row of showParams) {
                if (!rows.has(row)) showParams.delete(row);
            }
            for (const { target, slot } of keyDraftSlots.values()) {
                if (rows.get(target.row) !== target.name) slot.preserve(true);
            }
        });
    });
    onDestroy(() => {
        for (const { slot } of keyDraftSlots.values()) slot.dispose();
    });

    /**
     * Bumped whenever this device's plugin list or the withheld plugins may have changed: the
     * `devicePlugins.ts` helpers read module state Svelte does not track, so every template read goes
     * through the helpers below, which read this first.
     */
    let deviceRevision = $state(0);
    const bumpDeviceRevision = () => {
        deviceRevision += 1;
    };
    const stopWithheldWatch = onWithheldChange(bumpDeviceRevision);
    const stopListWatch = onDeviceListChangedElsewhere(bumpDeviceRevision);
    onDestroy(() => {
        stopWithheldWatch();
        stopListWatch();
        stopPrivateNetworkWatch();
    });
    function offHere(name: string): boolean {
        void deviceRevision;
        return pluginOffHere(name);
    }
    function withheld(plugin: RisuPlugin): boolean {
        void deviceRevision;
        return pluginWithheld(plugin);
    }
    const withheldHere = $derived.by(() => {
        void deviceRevision;
        return withheldPlugins();
    });
    const withheldNames = $derived.by(() => {
        void deviceRevision;
        return withheldPluginNames();
    });
    const withheldAuxNames = $derived(
        withheldHere.filter(pluginNeededForAuxRequests).map((plugin) => plugin.displayName || plugin.name),
    );

    async function switchOffHere(target: PluginRowTarget, off: boolean) {
        if (!resolvePlugin(target)) return;
        // The list write and the withheld check run before the first await, so the page follows at once.
        const switched = setPluginOffHere(target.name, off);
        bumpDeviceRevision();
        try {
            await switched;
        } catch (error) {
            alertError(language.devicePlugins.switchFailed(String(error)));
        }
    }

    /** Names whose load for now this page started and that has not settled yet. */
    const loadingForNow = new SvelteSet<string>();
    function canLoadForNow(name: string) {
        return !pluginsOff && !loadingForNow.has(name);
    }

    async function loadForNow(target: PluginRowTarget) {
        const { name } = target;
        if (!canLoadForNow(name) || !resolvePlugin(target)) return;
        loadingForNow.add(name);
        try {
            await loadPluginForNow(name);
        } catch (error) {
            alertError(language.devicePlugins.loadFailed(String(error)));
        } finally {
            loadingForNow.delete(name);
            bumpDeviceRevision();
        }
    }

    function parseInstanceLocalKeys(text: string): string[] {
        return pluginInstanceLocalKeys({ instanceLocalKeys: text.split(/\r?\n/) });
    }

    /** Resolve at commit; missing rows neither mutate a successor nor restart plugins. */
    function writeInstanceLocalKeys(target: PluginRowTarget, keys: string[]): boolean {
        const plugin = resolvePlugin(target);
        if (!plugin) return false;
        const next = pluginInstanceLocalKeys({ instanceLocalKeys: keys });
        const previous = pluginInstanceLocalKeys(plugin);
        if (next.length === previous.length && next.every((key, at) => key === previous[at])) return true;
        plugin.instanceLocalKeys = next;
        requestPluginReload();
        return true;
    }

    const confirmingUnsafeWrites = new SvelteSet<symbol>();
    async function setLegacyUnsafeWrites(target: PluginRowTarget, enabled: boolean) {
        const plugin = resolvePlugin(target);
        if (!plugin) return;
        if (!enabled) {
            plugin.allowLegacyUnsafeWrites = false;
            return;
        }
        if (pluginAllowsLegacyUnsafeWrites(plugin) || confirmingUnsafeWrites.has(target.row)) return;
        confirmingUnsafeWrites.add(target.row);
        try {
            const name = textInQuestion(plugin.displayName ?? target.name);
            if (!(await alertConfirm(language.pluginAllowLegacyUnsafeWritesConfirm.replace("{name}", () => name))))
                return;
            const current = resolvePlugin(target);
            if (current?.version === "3.0") current.allowLegacyUnsafeWrites = true;
        } finally {
            confirmingUnsafeWrites.delete(target.row);
        }
    }
</script>

<h2 class="mb-2 text-2xl font-bold mt-2">{language.plugin}</h2>

{#if hosts.length > 0}
    <section class="mb-4 flex flex-col gap-2 text-textcolor">
        <h3 class="text-base font-medium">{language.serverJob.remoteHost.reload}</h3>
        <ul class="flex flex-col gap-2">
            {#each hosts as host (host.name)}
                <li class="flex flex-wrap items-center gap-2 rounded-md border border-darkborderc px-3 py-2">
                    <span class="min-w-0 grow break-words">
                        {(host.count > 1
                            ? language.serverJob.remoteSend.settings.hostTabs
                            : language.serverJob.remoteSend.settings.host
                        ).replace(/\{(name|count)\}/g, (_, field) =>
                            field === "name"
                                ? host.name || language.serverJob.remoteHost.unnamedHost
                                : String(host.count),
                        )}
                    </span>
                    <button
                        type="button"
                        class="shrink-0 rounded-md border border-darkborderc px-2 py-1 hover:bg-darkbutton disabled:opacity-50"
                        disabled={$hostReloadPending.has(host.clientId)}
                        onclick={() => requestHostReload(host)}
                    >
                        {$hostReloadPending.has(host.clientId)
                            ? language.serverJob.remoteHost.reloadPending
                            : language.serverJob.remoteHost.reload}
                    </button>
                </li>
            {/each}
        </ul>
        <p class="text-xs text-textcolor2">{language.serverJob.remoteHost.reloadHelp}</p>
    </section>
{/if}

<button class="rounded bg-darkbutton p-2 mb-4 text-textcolor" onclick={() => (showPluginData = !showPluginData)}>
    {showPluginData ? language.goback : language.pluginData}
</button>

{#if showPluginData}
    <PluginDataSettings />
{:else}
    <span class="text-draculared text-xs mb-4">{language.pluginWarn} {language.pluginPermissionLimits}</span>

    <div class="mb-4 flex flex-col gap-1 rounded-md border border-darkborderc p-3">
        <CheckInput
            name={language.pluginAllowPrivateNetwork}
            disabled={savingPrivateNetwork}
            margin={false}
            bind:check={
                () => privateNetworkAllowed,
                (enabled) => {
                    void togglePluginPrivateNetwork(enabled);
                }
            }
        />
        <p class="text-xs text-draculared">{language.pluginAllowPrivateNetworkWarning}</p>
    </div>

    {#if pluginsOff}
        <!-- Safe boot: `loadPlugins` loads nothing in this page load, so the controls below only save. -->
        <span class="text-textcolor2 text-xs mb-4">{language.safeBootPluginsOff}</span>
    {/if}

    {#if withheldNames.length > 0}
        <p class="text-textcolor2 text-xs mb-4">
            {[
                language.devicePlugins.bannerOff(withheldNames.join(", "), withheldNames.length),
                language.devicePlugins.bannerSends,
                ...(withheldAuxNames.length > 0
                    ? [language.devicePlugins.bannerAux(withheldAuxNames.join(", "), withheldAuxNames.length)]
                    : []),
                language.devicePlugins.bannerDisplay(withheldNames.length),
            ].join(" ")}
        </p>
    {/if}

    {#snippet pluginList(items: readonly PluginCatalogRow[])}
        {#each items as { plugin, identity }, i (identity)}
            <!-- Capture once for this keyed lifetime; teardown must never reread a detached record wrapper. -->
            {@const target = untrack(() =>
                pluginFieldContext({ name: plugin.name, row: identity }, "instanceLocalKeys"),
            )}
            {#if i !== 0}
                <div class="border-darkborderc mt-2 mb-2 w-full border-solid border-b-1 seperator"></div>
            {/if}
            <div
                class="flex gap-2 risu-list-row"
                aria-labelledby="show-params"
                aria-expanded={showParams.has(identity)}
                role="button"
                tabindex="0"
                onclick={() => toggleParams(identity)}
                onkeydown={(event) => {
                    if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
                        event.preventDefault();
                        toggleParams(identity);
                    }
                }}
            >
                <div class="font-bold grow">
                    <span>
                        {plugin.displayName ?? plugin.name}
                    </span>
                    {#if hotReloading.includes(plugin.name)}
                        <span class="text-sm rounded bg-amber-700 ml-2 px-2 py-1 text-white"> Hot </span>
                    {/if}
                    {#if plugin.version !== "3.0"}
                        <span
                            class="text-xs rounded border border-draculared text-draculared ml-2 px-2 py-0.5"
                            title={language.pluginApiVersionUnsupported}
                        >
                            {language.pluginApiVersionUnsupportedBadge} (API {plugin.version ?? "?"})
                        </span>
                    {/if}
                </div>
                {#if plugin.customLink}
                    {#each plugin.customLink as link}
                        {#if typeof link.link === "string" && (link.link.startsWith("http://") || link.link.startsWith("https://"))}
                            <a
                                href={link.link}
                                target="_blank"
                                rel="nofollow noopener noreferrer"
                                class="text-textcolor2 hover:text-textcolor cursor-pointer"
                                title={link.hoverText}
                                onclick={(event) => event.stopPropagation()}
                            >
                                <LinkIcon></LinkIcon>
                            </a>
                        {/if}
                    {/each}
                {/if}

                {#if plugin.updateURL}
                    {#await checkPluginUpdate(plugin) then updateInfo}
                        {#if updateInfo}
                            <button
                                class="text-green-400 hover:gray-200 cursor-pointer"
                                onclick={async (event) => {
                                    event.stopPropagation();
                                    const { name, script, updateURL } = plugin;
                                    if (!(await alertConfirm(language.pluginUpdateFoundInstallIt))) return;
                                    if (resolvePlugin(target))
                                        await updatePlugin({ name, script, updateURL }, target.row);
                                }}
                            >
                                <PlusIcon />
                            </button>
                        {/if}
                    {/await}
                {/if}

                <button
                    class="textcolor2 hover:gray-200 cursor-pointer"
                    onclick={async (event) => {
                        event.stopPropagation();
                        const current = resolvePlugin(target);
                        if (current) {
                            current.enabled = !current.enabled;
                            loadPlugins();
                        }
                        event.preventDefault();
                    }}
                >
                    {#if plugin.enabled}
                        <PowerIcon />
                    {:else}
                        <PowerOffIcon />
                    {/if}
                </button>

                <button
                    type="button"
                    class="text-textcolor2 hover:text-textcolor cursor-pointer disabled:opacity-50"
                    aria-label={language.itemFolders.moveToFolder}
                    title={language.itemFolders.moveToFolder}
                    disabled={!plugin.name.trim()}
                    onclick={(event) => {
                        event.stopPropagation();
                        void movePluginToFolder(target);
                    }}
                >
                    <FolderInputIcon />
                </button>

                <button
                    class="text-textcolor2 hover:text-textcolor cursor-pointer disabled:opacity-50"
                    disabled={changingPermissions}
                    onclick={async (event) => {
                        event.stopPropagation();
                        const { name, displayName, script } = plugin;
                        changingPermissions = true;
                        try {
                            const current = resolvePlugin(target);
                            if (!current) return;
                            let saved = false;
                            try {
                                const reviewed = current?.script ?? script;
                                saved = await reviewPluginPermissions(
                                    { name, displayName, script: reviewed },
                                    {
                                        stillCurrent: () => resolvePlugin(target)?.script === reviewed,
                                    },
                                );
                            } catch (error) {
                                // Restart running plugins so none keeps a capability the list no longer
                                // allows, even when the save failed.
                                await loadPlugins().catch(reportPluginReloadError);
                                throw error;
                            }
                            if (saved) await loadPlugins().catch(reportPluginReloadError);
                        } catch (error) {
                            alertError(language.pluginPermissionSaveError.replace("{error}", String(error)));
                        } finally {
                            changingPermissions = false;
                        }
                    }}>{language.pluginPermissionsEdit}</button
                >

                <button
                    class="text-textcolor2 hover:text-textcolor cursor-pointer disabled:opacity-50"
                    disabled={changingPermissions}
                    onclick={async (event) => {
                        event.stopPropagation();
                        const { name } = plugin;
                        changingPermissions = true;
                        try {
                            if (
                                await alertConfirm(
                                    language.pluginResetPermissionsConfirm.replace("{name}", () =>
                                        textInQuestion(plugin.displayName ?? name),
                                    ),
                                )
                            ) {
                                const current = resolvePlugin(target);
                                if (!current) return;
                                await resetPluginPermissions(name, current.script).catch(
                                    reportPluginPermissionResetError,
                                );
                                // Restart running plugins so none keeps a capability it already obtained,
                                // even when the revoke failed.
                                await loadPlugins().catch(reportPluginReloadError);
                            }
                        } catch (error) {
                            alertError(error instanceof Error ? error.message : String(error));
                        } finally {
                            changingPermissions = false;
                        }
                    }}>{language.pluginResetPermissions}</button
                >

                <button
                    class="text-textcolor2 hover:text-textcolor cursor-pointer disabled:opacity-50"
                    disabled={changingPermissions}
                    aria-label={language.pluginRemove}
                    onclick={async (event) => {
                        event.stopPropagation();
                        const { name } = plugin;
                        changingPermissions = true;
                        try {
                            const removal = await alertConfirmWithCheckbox(
                                language.removeConfirm + textInQuestion(plugin.displayName ?? name),
                                language.pluginRemoveStoredData,
                            );
                            if (!removal.confirmed) return;
                            const plugins = settings.plugins ?? [];
                            const index = plugins.findIndex(
                                (entry) => entry.name === target.name && recordValueIdentity(entry) === target.row,
                            );
                            if (index === -1) return;
                            const script = plugins[index].script;
                            const atomic =
                                Boolean(name) &&
                                !name.includes("\u0000") &&
                                plugins.filter((entry) => entry.name === name).length === 1 &&
                                (await uninstallPluginWithStorage(name, {
                                    deleteOwnedStorage: removal.checked,
                                    expectedRow: target.row,
                                }));
                            if (!atomic) {
                                const currentPlugins = settings.plugins ?? [];
                                const currentIndex = currentPlugins.findIndex(
                                    (entry) => entry.name === target.name && recordValueIdentity(entry) === target.row,
                                );
                                if (currentIndex === -1) return;
                                currentPlugins.splice(currentIndex, 1);
                            }
                            // The device list keeps a name only while a row has it.
                            const hasOwner = () => settings.plugins?.some((entry) => entry.name === name);
                            const unowned = !hasOwner();
                            let dropFromDeviceList = false;
                            if (unowned) {
                                dropItemFromFolders("pluginFolders", name);
                                dropFromDeviceList = pluginOffHere(name);
                                for (const profile of settings.modelProfiles ?? []) {
                                    if (profile.currentPluginProvider === name) {
                                        profile.currentPluginProvider = "";
                                    }
                                }
                            }
                            notePluginArgumentsChanged();
                            // Start revocation first so it can capture the loaded script before unload.
                            const [revocation, reload] = await Promise.allSettled([
                                resetPluginPermissions(name, script),
                                // Dropping the name from the device list reloads the plugins itself.
                                dropFromDeviceList ? setPluginOffHere(name, false) : loadPlugins(),
                            ]);
                            if (revocation.status === "rejected") reportPluginPermissionResetError(revocation.reason);
                            if (reload.status === "rejected") {
                                reportPluginReloadError(reload.reason);
                                return;
                            }
                            // Wait for unload on the local path, then recheck ownership before deleting.
                            if (!atomic && removal.checked && unowned && !hasOwner()) {
                                deleteOwnedPluginStorage(name);
                            }
                        } catch (error) {
                            alertError(error instanceof Error ? error.message : String(error));
                        } finally {
                            changingPermissions = false;
                        }
                    }}
                >
                    <TrashIcon />
                </button>
            </div>
            {#if plugin.version === "3.0"}
                <div class="mt-2 flex flex-col gap-2 text-textcolor">
                    {#if plugin.enabled}
                        <CheckInput
                            name={language.devicePlugins.offHere}
                            bind:check={
                                () => offHere(plugin.name),
                                (value) => {
                                    void switchOffHere(target, value);
                                }
                            }
                        />
                        <p class="text-xs text-textcolor2">{language.devicePlugins.offHereHelp}</p>
                        {#if offHere(plugin.name)}
                            {#if withheld(plugin)}
                                <button
                                    type="button"
                                    class="self-start rounded-md border border-darkborderc px-2 py-1 text-sm hover:bg-darkbutton disabled:opacity-50"
                                    disabled={!canLoadForNow(plugin.name)}
                                    onclick={() => void loadForNow(target)}
                                >
                                    {language.devicePlugins.loadForNow}
                                </button>
                            {:else}
                                <p class="text-xs text-textcolor2">{language.devicePlugins.loadedForNow}</p>
                            {/if}
                        {/if}
                        <CheckInput
                            name={language.devicePlugins.neededForAuxRequests}
                            bind:check={
                                () => pluginNeededForAuxRequests(resolvePlugin(target)),
                                (value) => updatePluginRow(target, (current) => (current.neededForAuxRequests = value))
                            }
                        />
                        <p class="text-xs text-textcolor2">{language.devicePlugins.neededForAuxRequestsHelp}</p>
                    {/if}
                    <CheckInput
                        name={language.pluginAllowLegacyUnsafeWrites}
                        disabled={confirmingUnsafeWrites.has(target.row)}
                        bind:check={
                            () => pluginAllowsLegacyUnsafeWrites(resolvePlugin(target)),
                            (value) => {
                                void setLegacyUnsafeWrites(target, value);
                            }
                        }
                    />
                    <p class="text-xs text-textcolor2">{language.pluginAllowLegacyUnsafeWritesHelp}</p>
                    <CheckInput
                        name={language.pluginCompletionWait}
                        bind:check={
                            () => pluginCompletionQuietMs(resolvePlugin(target)) !== null,
                            (value) => updatePluginRow(target, (current) => (current.completionWait = value))
                        }
                    />
                    {#if pluginCompletionQuietMs(resolvePlugin(target)) !== null}
                        <label for={`${target.id}-completion-quiet`}>{language.pluginCompletionQuietSeconds}</label>
                        <NumberInput
                            id={`${target.id}-completion-quiet`}
                            min={PLUGIN_COMPLETION_QUIET_SECONDS.min}
                            max={PLUGIN_COMPLETION_QUIET_SECONDS.max}
                            bind:value={
                                () => {
                                    const quietMs = pluginCompletionQuietMs(resolvePlugin(target));
                                    return quietMs === null ? PLUGIN_COMPLETION_QUIET_SECONDS.default : quietMs / 1000;
                                },
                                (value) => {
                                    if (Number.isFinite(value)) {
                                        updatePluginRow(
                                            target,
                                            (current) =>
                                                (current.completionQuietSeconds = Math.min(
                                                    PLUGIN_COMPLETION_QUIET_SECONDS.max,
                                                    Math.max(PLUGIN_COMPLETION_QUIET_SECONDS.min, Math.floor(value)),
                                                )),
                                        );
                                    }
                                }
                            }
                        />
                        <p class="text-xs text-textcolor2">
                            {language.pluginCompletionWaitHelp
                                .replace(
                                    "{place}",
                                    [language.display, language.displayTabSoundNotifications].join(" → "),
                                )
                                .replace("{seconds}", String(settings.ui.completionWaitMaxSeconds))}
                        </p>
                    {/if}
                    <CheckInput
                        name={language.pluginChatInstances}
                        bind:check={
                            () => resolvePlugin(target)?.chatInstances === true,
                            (value) =>
                                updatePluginRow(target, (current) => {
                                    if ((current.chatInstances === true) === value) return;
                                    current.chatInstances = value;
                                    requestPluginReload();
                                })
                        }
                    />
                    {#if resolvePlugin(target)?.chatInstances === true && pluginInstanceLocalKeys(resolvePlugin(target)).length === 0}
                        <p class="text-xs text-textcolor2">{language.pluginChatInstancesNeedKey}</p>
                    {/if}
                    <label for={target.id}>{language.pluginInstanceLocalKeys}</label>
                    <TextAreaInput
                        id={target.id}
                        popupEditorContext={target}
                        ariaLabel={`${target.name}: ${language.pluginInstanceLocalKeys}`}
                        mayHoldKey
                        optimaizedInput={false}
                        bind:value={
                            () =>
                                instanceKeyDrafts.get(target.row) ??
                                pluginInstanceLocalKeys(resolvePlugin(target)).join("\n"),
                            (value) => editInstanceKeys(target, value)
                        }
                        onchange={(event) => finishInstanceKeys(target, event.currentTarget.value)}
                    />
                    <p class="text-xs text-textcolor2">{language.pluginInstanceLocalKeysHelp}</p>
                    {#each (KNOWN_INSTANCE_LOCAL_KEYS[plugin.name] ?? []).filter((key) => !pluginInstanceLocalKeys(resolvePlugin(target)).includes(key)) as key (key)}
                        <button
                            type="button"
                            class="self-start rounded-md border border-darkborderc px-2 py-1 text-sm hover:bg-darkbutton"
                            onclick={() => {
                                const draft = instanceKeyDrafts.get(target.row);
                                const listed =
                                    draft === undefined
                                        ? pluginInstanceLocalKeys(resolvePlugin(target))
                                        : parseInstanceLocalKeys(draft);
                                finishInstanceKeys(target, [...listed, key].join("\n"));
                            }}
                        >
                            {language.pluginInstanceLocalKeysSuggestion.replace("{key}", key)}
                        </button>
                    {/each}
                </div>
            {/if}
            {@const argumentKeys = Object.keys(plugin.arguments ?? {})}
            {#if showParams.has(identity) && argumentKeys.some((arg) => !arg.startsWith("hidden_"))}
                <div class="flex flex-col mt-2 bg-dark-900/50 p-3 risu-list-editor">
                    {#each argumentKeys as arg}
                        {#if !arg.startsWith("hidden_")}
                            {@const current = pluginArgumentValue(resolvePlugin(target), arg)}
                            {#if typeof plugin?.argMeta?.[arg]?.divider === "string"}
                                {#if plugin?.argMeta?.[arg]?.divider}
                                    <div class="flex items-center mt-6">
                                        <div aria-hidden="true" class="w-full border-t border-darkborderc"></div>
                                        <div class="relative flex justify-center">
                                            <span class="px-2 text-sm text-textarea text-nowrap"
                                                >{plugin?.argMeta?.[arg]?.divider}</span
                                            >
                                        </div>
                                        <div aria-hidden="true" class="w-full border-t border-darkborderc"></div>
                                    </div>
                                {:else}
                                    <div aria-hidden="true" class="w-full border-t border-darkborderc mt-6"></div>
                                {/if}
                            {/if}
                            <span class="mb-2 mt-6">{plugin?.argMeta?.[arg]?.name || arg}</span>
                            {#if plugin?.argMeta?.[arg]?.description}
                                <span class="mb-2 text-sm text-textcolor2">{plugin?.argMeta?.[arg]?.description}</span>
                            {/if}
                            {#if Array.isArray(plugin.arguments[arg])}
                                <SelectInput
                                    className="mt-2 mb-4"
                                    bind:value={() => current ?? "", (value) => writeArgument(target, arg, value)}
                                >
                                    {#each plugin.arguments[arg] as option}
                                        <OptionInput value={option}>{option}</OptionInput>
                                    {/each}
                                </SelectInput>
                            {:else if plugin.arguments[arg] === "string"}
                                {#if plugin?.argMeta?.[arg]?.textarea}
                                    <TextAreaInput
                                        bind:value={
                                            () => String(current ?? ""), (value) => writeArgument(target, arg, value)
                                        }
                                        popupEditorContext={pluginFieldContext(target, `argument:${arg}`)}
                                        ariaLabel={`${target.name}: ${arg}`}
                                        mayHoldKey
                                        placeholder={plugin?.argMeta?.[arg]?.placeholder}
                                    />
                                {:else if plugin?.argMeta?.[arg]?.radio}
                                    {#each plugin?.argMeta?.[arg]?.radio?.split(",") as radioOption}
                                        <CheckInput
                                            check={current === radioOption.split("|").at(-1)}
                                            onChange={(e) => {
                                                if (e) {
                                                    writeArgument(target, arg, radioOption.split("|").at(-1));
                                                }
                                            }}
                                            margin={false}
                                            name={radioOption.split("|").at(0)}
                                        />
                                    {/each}
                                {:else}
                                    <TextInput
                                        bind:value={
                                            () => String(current ?? ""), (value) => writeArgument(target, arg, value)
                                        }
                                        placeholder={plugin?.argMeta?.[arg]?.placeholder}
                                    />
                                {/if}
                            {:else if plugin.arguments[arg] === "int"}
                                {#if plugin?.argMeta?.[arg]?.checkbox}
                                    <CheckInput
                                        check={current === "1" || current === 1}
                                        onChange={(e) => {
                                            writeArgument(target, arg, e ? "1" : "0");
                                        }}
                                        margin={false}
                                        name={plugin?.argMeta?.[arg]?.checkbox === "1"
                                            ? language.enable
                                            : plugin?.argMeta?.[arg]?.checkbox}
                                    />
                                {:else if plugin?.argMeta?.[arg]?.radio}
                                    {#each plugin?.argMeta?.[arg]?.radio?.split(",") as radioOption}
                                        {@const parsedValue = parseInt(radioOption.split("|").at(-1))}
                                        {@const radioValue = Number.isFinite(parsedValue) ? parsedValue : 0}
                                        <CheckInput
                                            check={current === radioValue}
                                            onChange={(e) => {
                                                if (e) {
                                                    writeArgument(target, arg, radioValue);
                                                }
                                            }}
                                            margin={false}
                                            name={radioOption.split("|").at(0)}
                                        />
                                    {/each}
                                {:else}
                                    <NumberInput
                                        bind:value={
                                            () => Number(current ?? 0),
                                            (value) => {
                                                if (Number.isFinite(value)) writeArgument(target, arg, value);
                                            }
                                        }
                                        placeholder={plugin?.argMeta?.[arg]?.placeholder}
                                    />
                                {/if}
                            {/if}
                        {/if}
                    {/each}
                </div>
            {/if}
        {/each}
    {/snippet}

    <div class="border-solid border-darkborderc p-2 flex flex-col border-1 risu-panel risu-list risu-plugin-list">
        {#if !settings.plugins || settings.plugins?.length === 0}
            <span class="text-textcolor2">{language.noPlugins}</span>
        {/if}

        {#each catalog.folders as { folder, items } (folder.id)}
            {@const open = !isFolderFolded("pluginFolders", folder.id)}
            {@const name = folderDisplayName(folder.name, language.itemFolders.unnamed)}
            {@const { enabledCount, totalCount, enable } = folderEnableAction(items)}
            {@const enableLabel = enable ? language.itemFolders.enableAll : language.itemFolders.disableAll}
            <ModuleFolderRow
                name={folder.name}
                count={`${enabledCount} / ${totalCount}`}
                {open}
                ontoggle={() => toggleFolder(folder.id)}
            >
                {#snippet buttons()}
                    <button
                        type="button"
                        class="text-textcolor2 hover:text-textcolor mr-2 cursor-pointer disabled:opacity-50"
                        aria-label={`${enableLabel}: ${name}`}
                        title={enableLabel}
                        disabled={totalCount === 0}
                        onclick={() => switchFolderPlugins(items, enable)}
                    >
                        {#if enable}<PowerIcon size={18} />{:else}<PowerOffIcon size={18} />{/if}
                    </button>
                    <button
                        type="button"
                        class="text-textcolor2 hover:text-textcolor mr-2 cursor-pointer"
                        aria-label={`${language.itemFolders.rename}: ${name}`}
                        title={language.itemFolders.rename}
                        onclick={() => renameFolder(folder.id, folder.name)}
                    >
                        <PencilIcon size={18} />
                    </button>
                    <button
                        type="button"
                        class="text-textcolor2 hover:text-textcolor mr-2 cursor-pointer"
                        aria-label={`${language.itemFolders.remove}: ${name}`}
                        title={language.itemFolders.remove}
                        onclick={() => deleteFolder(folder.id)}
                    >
                        <TrashIcon size={18} />
                    </button>
                {/snippet}
            </ModuleFolderRow>
            {#if open && items.length > 0}
                <div class="ml-6 flex flex-col">
                    {@render pluginList(items)}
                </div>
            {/if}
        {/each}
        {@render pluginList(catalog.root)}
    </div>
    <div class="text-textcolor2 mt-2 flex gap-2 risu-icon-row">
        <button
            onclick={() => {
                importPlugin();
            }}
            class="hover:text-textcolor cursor-pointer"
        >
            <PlusIcon />
        </button>

        <button
            type="button"
            class="hover:text-textcolor cursor-pointer"
            aria-label={language.itemFolders.newFolder}
            title={language.itemFolders.newFolder}
            onclick={newFolder}
        >
            <FolderPlusIcon />
        </button>

        <button
            onclick={async () => {
                const v = parseInt(
                    await alertSelect(["Import plugin with hot reload", "Download plugin template", language.cancel]),
                );
                switch (v) {
                    case 0:
                        await hotReloadPluginFiles();
                        break;
                    case 1: {
                        const a = document.createElement("a");
                        a.href = "/plugin_start.7z";
                        a.download = "plugin_starter.7z";
                        document.body.appendChild(a);
                        try {
                            a.click();
                        } finally {
                            a.remove();
                        }
                    }
                }
            }}
            class="hover:text-textcolor cursor-pointer"
        >
            <CodeXmlIcon />
        </button>

        {#if (settings.plugins?.filter((p) => p.version === "3.0").length ?? 0) > 1}
            <button
                type="button"
                onclick={() => {
                    showOrder = true;
                }}
                class="hover:text-textcolor cursor-pointer"
                aria-label={language.pluginLoadOrder}
                title={language.pluginLoadOrder}
            >
                <ArrowUpDownIcon />
            </button>
        {/if}
    </div>
    {#if showOrder}
        <PluginOrderModal
            onclose={() => {
                showOrder = false;
            }}
            onapply={requestPluginReload}
        />
    {/if}
{/if}
