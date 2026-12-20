<script module lang="ts">
    import { lazyComponent } from "src/ts/gui/lazyComponent.svelte";

    import type { Component } from "svelte";
    import {
        STORAGE_SETTINGS_MENU,
        MODEL_SETTINGS_MENU,
        MODEL_PROFILES_SETTINGS_MENU,
        API_KEYS_SETTINGS_MENU,
        PROMPT_SETTINGS_MENU,
        MEMORY_SETTINGS_MENU,
        IMAGE_GENERATION_SETTINGS_MENU,
        VOICE_SETTINGS_MENU,
        TRANSLATION_SETTINGS_MENU,
        INPUT_HOOKS_SETTINGS_MENU,
        REQUEST_INTERCEPTION_SETTINGS_MENU,
        INTERACTION_SETTINGS_MENU,
        DEVICE_LINK_SETTINGS_MENU,
        CREDITS_SETTINGS_MENU,
    } from "src/ts/stores.svelte";

    const promptPresets = lazyComponent(() => import("./Pages/PromptPresetSettings.svelte"));
    const promptTemplate = lazyComponent(() => import("./Pages/PromptSettings.svelte"));
    const pages: Partial<Record<number, { readonly component: Component<Record<string, never>> | undefined }>> = {
        0: lazyComponent(() => import("./Pages/UserSettings.svelte")),
        [STORAGE_SETTINGS_MENU]: lazyComponent(() => import("./Pages/StorageSettings.svelte")),
        [MODEL_SETTINGS_MENU]: lazyComponent(() => import("./Pages/ModelSettings.svelte")),
        [MODEL_PROFILES_SETTINGS_MENU]: lazyComponent(() => import("./Pages/ModelProfilesSettings.svelte")),
        [API_KEYS_SETTINGS_MENU]: lazyComponent(() => import("./Pages/ApiKeysSettings.svelte")),
        [PROMPT_SETTINGS_MENU]: promptPresets,
        [MEMORY_SETTINGS_MENU]: lazyComponent(() => import("./Pages/MemorySettings.svelte")),
        [IMAGE_GENERATION_SETTINGS_MENU]: lazyComponent(() => import("./Pages/ImageGenerationSettings.svelte")),
        [VOICE_SETTINGS_MENU]: lazyComponent(() => import("./Pages/VoiceSettings.svelte")),
        3: lazyComponent(() => import("./Pages/DisplaySettings.svelte")),
        4: lazyComponent(() => import("./Pages/PluginSettings.svelte")),
        6: lazyComponent(() => import("./Pages/AdvancedSettings.svelte")),
        10: lazyComponent(() => import("./Pages/LanguageSettings.svelte")),
        [TRANSLATION_SETTINGS_MENU]: lazyComponent(() => import("./Pages/TranslationSettings.svelte")),
        [INPUT_HOOKS_SETTINGS_MENU]: lazyComponent(() => import("./Pages/InputHookSettings.svelte")),
        [REQUEST_INTERCEPTION_SETTINGS_MENU]: lazyComponent(() => import("./Pages/RequestInterceptionSettings.svelte")),
        [INTERACTION_SETTINGS_MENU]: lazyComponent(() => import("./Pages/InteractionSettings.svelte")),
        [DEVICE_LINK_SETTINGS_MENU]: lazyComponent(() => import("./Pages/DeviceLinkSettings.svelte")),
        11: lazyComponent(() => import("./Pages/AccessibilitySettings.svelte")),
        12: lazyComponent(() => import("./Pages/PersonaSettings.svelte")),
        14: lazyComponent(() => import("./Pages/Module/ModuleSettings.svelte")),
        13: promptTemplate,
        15: lazyComponent(() => import("./Pages/HotkeySettings.svelte")),
        77: lazyComponent(() => import("./Pages/ThanksPage.svelte")),
        [CREDITS_SETTINGS_MENU]: lazyComponent(() => import("./Pages/CreditsPage.svelte")),
    };
</script>

<script lang="ts">
    import { editedScope, settings } from "src/ts/storage/settingsViews.svelte";
    import {
        AccessibilityIcon,
        ActivityIcon,
        AudioLinesIcon,
        BrainIcon,
        ImageIcon,
        PackageIcon,
        BoxIcon,
        CodeIcon,
        ContactIcon,
        DatabaseBackupIcon,
        HardDriveIcon,
        HeartHandshakeIcon,
        GlobeIcon,
        LanguagesIcon,
        MonitorIcon,
        MonitorSmartphoneIcon,
        MousePointerClickIcon,
        CircleXIcon,
        KeyboardIcon,
        CpuIcon,
        ScrollTextIcon,
        BetweenHorizontalStartIcon,
        WebhookIcon,
    } from "@lucide/svelte";
    import { language } from "src/lang";
    import Alert from "src/lib/UI/GUI/Alert.svelte";
    import { untrack } from "svelte";
    import type { Attachment } from "svelte/attachments";
    import { getModelInfoForMode } from "src/ts/model/modellist";
    import { alertError } from "src/ts/alert";
    import { settingContext } from "src/ts/setting/utils";
    import type { SettingUnavailableReason } from "src/ts/setting/searchIndex";
    import {
        currentJump,
        finishJump,
        jumpVersion,
        openSetting,
        scrollToSection,
        scrollToSetting,
    } from "src/ts/setting/settingJump.svelte";
    import { additionalSettingsMenu, SettingsMenuIndex, settingsOpen } from "src/ts/stores.svelte";
    import PluginDefinedIcon from "../Others/PluginDefinedIcon.svelte";

    /**
     * The sidebar, in groups. An entry opens its first menu index and is highlighted on any of them:
     * Model covers three tabs (`src/lib/Setting/Pages/Model/ModelMenuTabs.svelte`), Prompt its template
     * editor (13). Labels are read at render, so a language switch shows in the next render.
     * Plugin-added menus follow Chat setup, Features, Interface, Data, and Advanced & about.
     *
     * The `language.settingsSearch` field replaces groups with hit labels, breadcrumbs and unavailable
     * reasons for a nonblank query. Click opens a hit; Enter opens the first, Escape clears (both ignore
     * IME composition). The component owns the query across phone page round trips, until settings close.
     *
     * Pages key on menu and `jumpVersion()` from `src/ts/setting/settingJump.svelte.ts`, so every search
     * jump remounts. The attachment scrolls/rings available item or section hits; unavailable hits show
     * `hiddenNote`/`noMainProfileNote` without opening a section/row. Each jump then calls `finishJump`.
     */

    interface NavEntry {
        menus: number[];
        icon: Component;
        label: () => string;
    }
    const navGroups: { id: string; label: () => string; entries: NavEntry[] }[] = [
        {
            id: "chat",
            label: () => language.settingsNavGroupChatSetup,
            entries: [
                {
                    menus: [MODEL_SETTINGS_MENU, MODEL_PROFILES_SETTINGS_MENU, API_KEYS_SETTINGS_MENU],
                    icon: CpuIcon,
                    label: () => language.model,
                },
                { menus: [PROMPT_SETTINGS_MENU, 13], icon: ScrollTextIcon, label: () => language.prompt },
                { menus: [12], icon: ContactIcon, label: () => language.persona },
            ],
        },
        {
            id: "features",
            label: () => language.settingsNavGroupFeatures,
            entries: [
                { menus: [MEMORY_SETTINGS_MENU], icon: BrainIcon, label: () => language.memorySettings },
                { menus: [IMAGE_GENERATION_SETTINGS_MENU], icon: ImageIcon, label: () => language.imageGeneration },
                { menus: [VOICE_SETTINGS_MENU], icon: AudioLinesIcon, label: () => language.voiceSettings },
                {
                    menus: [TRANSLATION_SETTINGS_MENU],
                    icon: LanguagesIcon,
                    label: () => language.translationSettings,
                },
                {
                    menus: [INPUT_HOOKS_SETTINGS_MENU],
                    icon: WebhookIcon,
                    label: () => language.inputHooks.navLabel,
                },
                {
                    menus: [REQUEST_INTERCEPTION_SETTINGS_MENU],
                    icon: BetweenHorizontalStartIcon,
                    label: () => language.requestInterception.navLabel,
                },
                { menus: [14], icon: PackageIcon, label: () => language.modules },
                { menus: [4], icon: CodeIcon, label: () => language.plugin },
                {
                    menus: [DEVICE_LINK_SETTINGS_MENU],
                    icon: MonitorSmartphoneIcon,
                    label: () => language.deviceLink.title,
                },
            ],
        },
        {
            id: "interface",
            label: () => language.settingsNavGroupInterface,
            entries: [
                { menus: [3], icon: MonitorIcon, label: () => language.display },
                {
                    menus: [INTERACTION_SETTINGS_MENU],
                    icon: MousePointerClickIcon,
                    label: () => language.interactionSettings,
                },
                { menus: [11], icon: AccessibilityIcon, label: () => language.accessibility },
                { menus: [10], icon: GlobeIcon, label: () => language.language },
                { menus: [15], icon: KeyboardIcon, label: () => language.hotkey },
            ],
        },
        {
            id: "data",
            label: () => language.settingsNavGroupData,
            entries: [
                { menus: [0], icon: DatabaseBackupIcon, label: () => language.backups },
                { menus: [STORAGE_SETTINGS_MENU], icon: HardDriveIcon, label: () => language.storagePage.navLabel },
            ],
        },
        {
            id: "advanced",
            label: () => language.settingsNavGroupAdvanced,
            entries: [
                { menus: [6], icon: ActivityIcon, label: () => language.advancedSettings },
                { menus: [77], icon: BoxIcon, label: () => language.supporterThanks },
                {
                    menus: [CREDITS_SETTINGS_MENU],
                    icon: HeartHandshakeIcon,
                    label: () => language.creditsPage.navLabel,
                },
            ],
        },
    ];
    /**
     * The settings search. The query lives as long as the settings stay open (this
     * component; a phone's page round trip keeps it); while it is non-empty the navigation lists the hits
     * instead of the groups. The context is the one the pages render with (`SettingsSections`).
     */
    let query = $state("");
    let searchSettings = $state.raw<typeof import("src/ts/setting/searchIndex").searchSettings>();
    let loadingSearch = $state(false);
    let pendingEnter: { input: HTMLElement; menu: number; version: number } | undefined;
    const hits = $derived(
        !query.trim()
            ? null
            : (searchSettings?.(query, settingContext({ modelInfo: getModelInfoForMode("model", editedScope()) })) ??
                  []),
    );

    async function updateQuery(text: string) {
        query = text;
        pendingEnter = undefined;
        if (!query.trim() || searchSettings || loadingSearch) return;
        loadingSearch = true;
        try {
            searchSettings = (await import("src/ts/setting/searchIndex")).searchSettings;
        } catch (error) {
            if ($settingsOpen && query.trim()) alertError(error instanceof Error ? error : String(error));
        } finally {
            loadingSearch = false;
        }
        // Enter can precede the first import. A new edit, navigation or unmount cancels it.
        const pending = pendingEnter;
        pendingEnter = undefined;
        if (
            pending?.input.isConnected &&
            $settingsOpen &&
            pending.menu === $SettingsMenuIndex &&
            pending.version === jumpVersion() &&
            hits?.length
        ) {
            openSetting(hits[0]);
        }
    }

    function onSearchKeydown(event: KeyboardEvent) {
        // An IME (Korean) uses Enter and Escape to end or cancel its composition.
        if (event.isComposing || event.keyCode === 229) return;
        if (event.key === "Enter" && hits && (hits.length > 0 || loadingSearch)) {
            event.preventDefault();
            event.stopPropagation();
            if (loadingSearch) {
                pendingEnter = {
                    input: event.currentTarget as HTMLElement,
                    menu: $SettingsMenuIndex,
                    version: jumpVersion(),
                };
            } else {
                openSetting(hits[0]);
            }
        } else if (event.key === "Escape" && query !== "") {
            event.preventDefault();
            event.stopPropagation();
            void updateQuery("");
        }
    }

    function unavailableHitText(reason: SettingUnavailableReason | undefined): string {
        return reason === "noMainProfile"
            ? language.settingsSearch.noMainProfileHit
            : language.settingsSearch.hiddenHit;
    }

    /** The unavailable hit's note on the page its jump mounted; any remount resets it. */
    let jumpNotice = $state<SettingUnavailableReason | null>(null);

    /**
     * Runs on each mount of the keyed page, after the page initialized (its tab, its accordions'
     * `startOpen`, the Connections selection): an available item/section hit scrolls and highlights;
     * an unavailable hit shows a note; an available page/tab hit only navigates. The jump then finishes.
     * Untracked, so it runs once per mount.
     */
    const runJump: Attachment<HTMLDivElement> = (page) => {
        let active = true;
        untrack(() => {
            const jump = currentJump();
            jumpNotice = jump && !jump.available ? (jump.reason ?? "hidden") : null;
            if (!jump) return;
            if (!jump.available) {
                finishJump(jump.version);
                return;
            }
            const isCurrent = () => active && page.isConnected && currentJump()?.version === jump.version;
            const scrolled =
                jump.kind === "item"
                    ? scrollToSetting(jump.id, page, isCurrent)
                    : jump.kind === "section" && jump.sectionId
                      ? scrollToSection(jump.sectionId, page, isCurrent)
                      : Promise.resolve(false);
            void scrolled.catch(() => false).finally(() => finishJump(jump.version));
        });
        return () => {
            active = false;
        };
    };

    if (window.innerWidth >= 900 && $SettingsMenuIndex === -1) {
        $SettingsMenuIndex = MODEL_SETTINGS_MENU;
    }

    /** From this width the list and the page show together. Matches `WIDE_SETTINGS_WIDTH` in `src/ts/router/router.svelte.ts`. */
    const WIDE_LAYOUT_WIDTH = 700;
    let windowWidth = $state(window.innerWidth);
    const isWide = $derived(windowWidth >= WIDE_LAYOUT_WIDTH);

    function onWindowResize() {
        windowWidth = window.innerWidth;
        // The router's `normalize()` applies the same rule, but runs only after a store change, which a
        // resize is not: without a page here the page pane would stay blank.
        if (isWide && $SettingsMenuIndex === -1) {
            $SettingsMenuIndex = MODEL_SETTINGS_MENU;
        }
    }

    const page = $derived(pages[$SettingsMenuIndex]);
    const Page = $derived(page?.component);
    const PromptPresets = $derived(page === promptPresets ? promptPresets.component : undefined);
    const PromptTemplate = $derived(page === promptTemplate ? promptTemplate.component : undefined);
    const goPromptTemplate = () => ($SettingsMenuIndex = 13);
    const onGoBack = () => ($SettingsMenuIndex = PROMPT_SETTINGS_MENU);
</script>

<svelte:window onresize={onWindowResize} />

<div class="h-full w-full flex justify-center rs-setting-cont setting-bg">
    <div class="h-full max-w-(--breakpoint-lg) w-full flex relative rs-setting-cont-2">
        {#if isWide || $SettingsMenuIndex === -1}
            <div
                class="flex h-full flex-col p-4 pt-8 gap-2 overflow-y-auto relative rs-setting-cont-3 shrink-0 bg-darkbg"
                class:w-full={!isWide}
            >
                <div class="flex flex-col gap-2" class:w-56={isWide}>
                    <input
                        type="search"
                        class="w-full rounded-md border border-darkborderc bg-transparent px-2 py-1 text-sm text-textcolor shadow-xs transition-colors duration-200 focus:border-borderc focus:outline-hidden focus:ring-2 focus:ring-borderc"
                        placeholder={language.settingsSearch.placeholder}
                        aria-label={language.settingsSearch.label}
                        autocomplete="off"
                        bind:value={() => query, updateQuery}
                        onkeydown={onSearchKeydown}
                    />
                    {#if hits !== null}
                        <div class="flex flex-col gap-1" role="group" aria-label={language.settingsSearch.label}>
                            {#each hits as hit (`${hit.kind}:${hit.id}`)}
                                <button
                                    class="flex flex-col items-start rounded-md px-2 py-1 text-left text-textcolor2 hover:bg-selected hover:text-textcolor"
                                    onclick={() => {
                                        openSetting(hit);
                                    }}
                                >
                                    <span class="break-words text-textcolor">{hit.label}</span>
                                    {#if hit.breadcrumb.length > 0}
                                        <span class="break-words text-xs">{hit.breadcrumb.join(" › ")}</span>
                                    {/if}
                                    {#if !hit.available}
                                        <span class="text-xs text-draculared">{unavailableHitText(hit.reason)}</span>
                                    {/if}
                                </button>
                            {/each}
                            {#if loadingSearch}
                                <p role="status" class="text-sm text-textcolor2">{language.loading}</p>
                            {:else if hits.length === 0}
                                <p class="text-sm text-textcolor2">{language.settingsSearch.empty}</p>
                            {/if}
                        </div>
                    {/if}
                </div>
                {#each hits === null ? navGroups : [] as group (group.id)}
                    <div class="flex flex-col gap-2" role="group" aria-labelledby="settings-nav-{group.id}">
                        <h3
                            id="settings-nav-{group.id}"
                            class="mt-2 text-xs font-semibold uppercase tracking-wide text-textcolor2"
                        >
                            {group.label()}
                        </h3>
                        {#each group.entries as entry (entry.menus[0])}
                            {@const selected = entry.menus.includes($SettingsMenuIndex)}
                            <button
                                class="flex gap-2 items-center hover:text-textcolor"
                                class:text-textcolor={selected}
                                class:text-textcolor2={!selected}
                                onclick={() => {
                                    $SettingsMenuIndex = entry.menus[0];
                                }}
                            >
                                <entry.icon />
                                <span>{entry.label()}</span>
                            </button>
                        {/each}
                        {#if group.id === "advanced"}
                            {#each additionalSettingsMenu as menu}
                                <button
                                    class="flex gap-2 items-center hover:text-textcolor text-textcolor2"
                                    onclick={() => {
                                        menu.callback();
                                    }}
                                >
                                    <PluginDefinedIcon ico={menu} />
                                    <span>{menu.name}</span>
                                </button>
                            {/each}
                        {/if}
                    </div>
                {/each}

                {#if !isWide}
                    <button
                        class="absolute top-2 right-2 hover:text-green-500 text-textcolor"
                        onclick={() => {
                            settingsOpen.set(false);
                        }}
                    >
                        <CircleXIcon size={settings.ui.settingsCloseButtonSize} />
                    </button>
                {/if}
            </div>
        {/if}
        {#if isWide || $SettingsMenuIndex !== -1}
            <!-- Keyed by the jump version too (never by the pending jump), so a jump remounts its page. -->
            {#key `${$SettingsMenuIndex}:${jumpVersion()}`}
                {#if Page}
                    <div
                        class="grow py-6 px-4 bg-bgcolor flex flex-col text-textcolor overflow-y-auto relative rs-setting-cont-4 min-w-0"
                        {@attach runJump}
                    >
                        {#if jumpNotice}
                            <Alert status="info" className="mb-4">
                                {jumpNotice === "noMainProfile"
                                    ? language.settingsSearch.noMainProfileNote
                                    : language.settingsSearch.hiddenNote}
                            </Alert>
                        {/if}
                        {#if PromptPresets}
                            <PromptPresets {goPromptTemplate} />
                        {:else if PromptTemplate}
                            <PromptTemplate {onGoBack} />
                        {:else}
                            <Page />
                        {/if}
                    </div>
                {/if}
            {/key}
            <button
                class="absolute top-2 right-2 hover:text-green-500 text-textcolor"
                onclick={() => {
                    if (isWide) {
                        settingsOpen.set(false);
                    } else {
                        $SettingsMenuIndex = -1;
                    }
                }}
            >
                <CircleXIcon size={settings.ui.settingsCloseButtonSize} />
            </button>
        {/if}
    </div>
</div>

<style>
    .setting-bg {
        background: linear-gradient(to right, var(--risu-theme-darkbg) 50%, var(--risu-theme-bgcolor) 50%);
    }
</style>
