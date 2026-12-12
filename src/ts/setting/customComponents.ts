import { createContext, type Component } from "svelte";

/**
 * Each lazy page imports its own panels and supplies them synchronously at mount, so a
 * search jump can measure a custom row on the same tick as other settings.
 */
interface PagePanels {
    Model: "CustomModelsSettings";
    PromptPreset: "BanCharacterSetSettings";
    Advanced: "SettingsExportButtons" | "DiagnosticsPanel" | "BrowserLogPanel" | "TrafficPanel";
    Storage:
        | "StorageHealth"
        | "StorageOverview"
        | "StorageCleanup"
        | "StorageSnapshots"
        | "StorageChatHistory"
        | "StorageOwners"
        | "StorageDetails";
    Display:
        | "ColorSchemeSelect"
        | "CssImportHosts"
        | "CustomColorSchemeEditor"
        | "CustomTextThemeEditor"
        | "CustomBackgroundToggle"
        | "NullableTextColorToggle"
        | "NotificationToggle";
    DeviceLink: "DeviceNameInput" | "HostModeButton" | "HandoffToggles" | "RemoteHostControls";
    Translation: "TranslatorPresetSettings";
}

export type CustomComponentId = PagePanels[keyof PagePanels];

const [getCustomComponents, provide] = createContext<Partial<Record<CustomComponentId, Component<any>>>>();
export { getCustomComponents };

export function setCustomComponents<Page extends keyof PagePanels>(panels: Record<PagePanels[Page], Component<any>>) {
    provide(panels);
}

/**
 * Props that can be passed to custom components
 */
export interface CustomComponentProps {
    /** Any additional props to pass to the component */
    [key: string]: unknown;
}
