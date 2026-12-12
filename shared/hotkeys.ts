import type { Hotkey } from "./settings.ts";

export type { Hotkey } from "./settings.ts";

/**
 * The `hotkeys` collection normalizer merges built-ins by `action`. The list keeps the legacy
 * `toggleVoice` and `webcam` bindings for compatibility. The settings table omits both.
 */
export const defaultHotkeys: Hotkey[] = [
    {
        key: "r",
        ctrl: true,
        alt: true,
        action: "reroll",
    },
    {
        key: "f",
        ctrl: true,
        alt: true,
        action: "unreroll",
    },
    {
        key: "t",
        ctrl: true,
        alt: true,
        action: "translate",
    },
    {
        key: "d",
        ctrl: true,
        alt: true,
        action: "remove",
    },
    {
        key: "e",
        ctrl: true,
        alt: true,
        action: "edit",
    },
    {
        key: "c",
        ctrl: true,
        alt: true,
        action: "copy",
    },
    {
        key: "Enter",
        ctrl: true,
        alt: true,
        action: "send",
    },
    {
        key: "s",
        ctrl: true,
        action: "settings",
    },
    {
        key: "h",
        ctrl: true,
        action: "home",
    },
    {
        key: "p",
        ctrl: true,
        action: "presets",
    },
    {
        key: "e",
        ctrl: true,
        action: "persona",
    },
    {
        key: "m",
        ctrl: true,
        action: "modelSelect",
    },
    {
        key: ".",
        ctrl: true,
        action: "toggleCSS",
    },
    {
        key: "[",
        ctrl: true,
        action: "prevChar",
    },
    {
        key: "]",
        ctrl: true,
        action: "nextChar",
    },
    {
        key: "`",
        ctrl: true,
        action: "quickMenu",
    },
    // The quick settings panel was removed: this action only shows the removal notice, and stays a
    // default so Ctrl+Q stays caught instead of reaching the browser.
    {
        key: "q",
        ctrl: true,
        action: "quickSettings",
    },
    {
        key: "v",
        ctrl: true,
        action: "toggleVoice",
    },
    {
        key: "l",
        ctrl: true,
        action: "toggleLog",
    },
    {
        key: "u",
        ctrl: true,
        action: "previewRequest",
    },
    {
        key: "w",
        ctrl: true,
        action: "webcam",
    },
    {
        key: " ",
        action: "focusInput",
    },
    {
        key: "g",
        ctrl: true,
        action: "scrollToActiveChar",
    },
    {
        key: "x",
        ctrl: true,
        action: "popupEditor",
    },
];
