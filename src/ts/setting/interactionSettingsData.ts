/**
 * Interaction Settings Data
 *
 * Data-driven definition for the InteractionSettings page: how the chat input sends (and whether a send
 * stops over the lore budget), how messages are edited and removed, how the menus and chat list behave,
 * and the chat's context usage meter. Moved from Accessibility (the `acc.` items) and Advanced (the
 * `adv.` items), keeping their ids.
 */

import { language } from "src/lang";
import { isMacOS } from "../platform";
import { batchRecordWrites } from "src/ts/storage/records.svelte";
import type { SettingItem, SettingSection } from "./types";
import { itemsById } from "./sections";
import { DEFAULT_NEW_CHAT_BINDING } from "../../../shared/chatBinding.ts";
import {
    CHAT_NAV_STYLES,
    CONTEXT_METER_FIXED_WARN,
    PROGRESS_INDICATOR_POSITIONS,
    resolveChatNavStyle,
    resolveProgressIndicatorPosition,
    resolveSendKeyMode,
    SEND_KEY_MODES,
} from "../../../shared/database.ts";

const sendKeyOptions = SEND_KEY_MODES.map((value) => ({
    value,
    get label() {
        return language.sendKey[value];
    },
}));

const progressIndicatorPositionOptions = PROGRESS_INDICATOR_POSITIONS.map((value) => ({
    value,
    get label() {
        return language.progressIndicatorPositions[value];
    },
}));

const chatNavStyleOptions = CHAT_NAV_STYLES.map((value) => ({
    value,
    get label() {
        return language.chatNavStyles[value];
    },
}));

export const interactionSettingsItems: SettingItem[] = [
    {
        id: "interaction.header",
        type: "header",
        labelKey: "interactionSettings",
        options: { level: "h2" },
    },
    {
        id: "acc.sendWithEnter",
        type: "select",
        labelKey: "sendKey.desktop",
        bindKey: "sendKeyDesktop",
        getValue: (ctx) => resolveSendKeyMode(ctx.settings.ui, false),
        setValue: (value, ctx) => {
            if (!SEND_KEY_MODES.includes(value)) return;
            const ui = ctx.settings.ui;
            batchRecordWrites(() => {
                // Preserve the inherited mobile key before updating the upstream compatibility flag.
                if (ui.sendKeyMobile === undefined) ui.sendKeyMobile = resolveSendKeyMode(ui, true);
                ui.sendKeyDesktop = value;
                ui.sendWithEnter = value === "enter";
            });
        },
        options: { selectOptions: sendKeyOptions },
        keywords: ["send", "enter", "keyboard", "submit", "desktop"],
    },
    {
        id: "interaction.sendKeyMobile",
        type: "select",
        labelKey: "sendKey.mobile",
        bindKey: "sendKeyMobile",
        getValue: (ctx) => resolveSendKeyMode(ctx.settings.ui, true),
        setValue: (value, ctx) => {
            if (SEND_KEY_MODES.includes(value)) ctx.settings.ui.sendKeyMobile = value;
        },
        options: { selectOptions: sendKeyOptions },
        keywords: ["send", "enter", "keyboard", "submit", "mobile", "touch"],
    },
    {
        id: "acc.useLegacyMacOSCtrlHotkeys",
        type: "check",
        labelKey: "useLegacyMacOSCtrlHotkeys",
        bindKey: "useLegacyMacOSCtrlHotkeys",
        helpKey: "useLegacyMacOSCtrlHotkeys",
        condition: () => isMacOS(),
        keywords: ["macos", "command", "ctrl", "control", "hotkey", "keyboard"],
    },
    {
        id: "interaction.loreBudgetStop",
        type: "check",
        labelKey: "loreBudgetStop",
        helpKey: "loreBudgetStop",
        bindKey: "loreBudgetStop",
        keywords: ["lorebook", "lore", "budget", "token", "limit", "stop", "send", "warn"],
    },
    {
        id: "interaction.generationProgressWindow",
        type: "check",
        labelKey: "generationProgressWindow",
        helpKey: "generationProgressWindow",
        bindKey: "generationProgressWindow",
        keywords: ["generation", "progress", "window", "server", "tokens", "speed"],
    },
    {
        id: "interaction.progressIndicatorPosition",
        type: "select",
        labelKey: "progressIndicatorPosition",
        helpKey: "progressIndicatorPosition",
        bindKey: "progressIndicatorPosition",
        getValue: (ctx) => resolveProgressIndicatorPosition(ctx.settings.ui.progressIndicatorPosition),
        setValue: (value, ctx) => {
            if (PROGRESS_INDICATOR_POSITIONS.includes(value)) ctx.settings.ui.progressIndicatorPosition = value;
        },
        options: { selectOptions: progressIndicatorPositionOptions },
        keywords: ["progress", "indicator", "generation", "memory", "position", "corner", "진행", "인디케이터", "위치"],
    },
    {
        id: "acc.clickToEdit",
        type: "check",
        labelKey: "clickToEdit",
        bindKey: "clickToEdit",
        keywords: ["click", "edit", "message"],
    },
    {
        id: "acc.enableBlockPartialEdit",
        type: "check",
        labelKey: "enableBlockPartialEdit",
        bindKey: "enableBlockPartialEdit",
        keywords: ["partial", "edit", "block", "hover"],
    },
    {
        id: "acc.enableDragPartialEdit",
        type: "check",
        labelKey: "enableDragPartialEdit",
        bindKey: "enableDragPartialEdit",
        keywords: ["partial", "edit", "drag", "selection"],
    },
    {
        id: "acc.longPressToPopupEditor",
        type: "check",
        labelKey: "longPressToPopupEditor",
        bindKey: "longPressToPopupEditor",
        keywords: ["long", "press", "popup", "editor"],
    },
    {
        id: "acc.disableAutoPopupMessageEditor",
        type: "check",
        labelKey: "disableAutoPopupMessageEditor",
        bindKey: "disableAutoPopupMessageEditor",
        keywords: ["disable", "auto", "popup", "editor", "edit", "message", "translation"],
    },
    {
        id: "acc.askRemoval",
        type: "check",
        labelKey: "askRemoval",
        bindKey: "askRemoval",
        keywords: ["ask", "removal", "confirm", "delete"],
    },
    {
        id: "acc.instantRemove",
        type: "check",
        labelKey: "instantRemove",
        bindKey: "instantRemove",
        keywords: ["instant", "remove", "delete"],
    },
    {
        id: "acc.swipe",
        type: "check",
        labelKey: "SwipeRegenerate",
        bindKey: "swipe",
        keywords: ["swipe", "regenerate", "gesture"],
    },
    {
        id: "acc.botSettingAtStart",
        type: "check",
        labelKey: "botSettingAtStart",
        bindKey: "botSettingAtStart",
        keywords: ["bot", "setting", "start", "open"],
    },
    {
        id: "acc.showMenuChatList",
        type: "check",
        labelKey: "showMenuChatList",
        bindKey: "showMenuChatList",
        keywords: ["menu", "chat", "list", "show"],
    },
    {
        id: "acc.sideMenuRerollButton",
        type: "check",
        labelKey: "sideMenuRerollButton",
        bindKey: "sideMenuRerollButton",
        keywords: ["side", "menu", "reroll", "button"],
    },
    {
        id: "acc.goCharacterOnImport",
        type: "check",
        labelKey: "goCharacterOnImport",
        bindKey: "goCharacterOnImport",
        keywords: ["character", "import", "navigate"],
    },
    {
        id: "acc.createFolderOnBranch",
        type: "check",
        labelKey: "createFolderOnBranch",
        bindKey: "createFolderOnBranch",
        keywords: ["create", "folder", "branch"],
    },
    {
        id: "acc.newChatBinding",
        type: "segmented",
        labelKey: "newChatBinding",
        bindKey: "newChatBinding",
        // Shown as the creation reads it (`initialChatBinding`): anything but `empty` is `inherit`, so
        // an unexpected value is not reset to the last option when the page opens.
        getValue: (ctx) => (ctx.settings.ui.newChatBinding === "empty" ? "empty" : DEFAULT_NEW_CHAT_BINDING),
        options: {
            segmentOptions: [
                { value: "inherit", labelKey: "newChatBindingInherit" },
                { value: "empty", labelKey: "newChatBindingEmpty" },
            ],
        },
        keywords: ["new", "chat", "preset", "persona", "binding", "inherit"],
    },
    // From Advanced.
    {
        id: "adv.scrollToActive",
        type: "check",
        labelKey: "enableScrollToActiveChar",
        bindKey: "enableScrollToActiveChar",
        helpKey: "enableScrollToActiveChar",
    },
    { id: "adv.bookmark", type: "check", labelKey: "bookmark", bindKey: "enableBookmark" },
    {
        id: "interaction.chatNavStyle",
        type: "select",
        labelKey: "chatNavStyle",
        helpKey: "chatNavStyle",
        bindKey: "chatNavStyle",
        getValue: (ctx) => resolveChatNavStyle(ctx.settings.ui.chatNavStyle),
        setValue: (value, ctx) => {
            if (CHAT_NAV_STYLES.includes(value)) ctx.settings.ui.chatNavStyle = value;
        },
        options: { selectOptions: chatNavStyleOptions },
        keywords: [
            "chat",
            "navigation",
            "bar",
            "scroll",
            "jump",
            "position",
            "vertical",
            "horizontal",
            "이동",
            "위치",
            "세로",
            "가로",
        ],
    },
    {
        id: "interaction.contextMeterEnabled",
        type: "check",
        labelKey: "contextMeter",
        bindKey: "contextMeter",
        keywords: ["context", "token", "meter", "usage", "history", "window"],
    },
    {
        id: "interaction.contextMeterTurnUnit",
        type: "segmented",
        labelKey: "contextMeterTurnUnit",
        helpKey: "contextMeterTurnUnit",
        bindKey: "contextMeterTurnUnit",
        condition: (ctx) => ctx.settings.ui.contextMeter,
        // Shown as the meter reads it: anything but `message` counts turns.
        getValue: (ctx) => (ctx.settings.ui.contextMeterTurnUnit === "message" ? "message" : "user"),
        options: {
            segmentOptions: [
                { value: "user", labelKey: "contextMeterTurnUnitUser" },
                { value: "message", labelKey: "contextMeterTurnUnitMessage" },
            ],
        },
        keywords: ["context", "turn", "message", "history", "window", "대화 내역", "대화 기록"],
    },
    {
        id: "interaction.contextMeterFixedWarn",
        type: "slider",
        labelKey: "contextMeterFixedWarn",
        helpKey: "contextMeterFixedWarn",
        bindKey: "contextMeterFixedWarn",
        condition: (ctx) => ctx.settings.ui.contextMeter,
        options: {
            min: CONTEXT_METER_FIXED_WARN.min,
            max: CONTEXT_METER_FIXED_WARN.max,
            customText: (value) => `${value}%`,
        },
        keywords: ["context", "fixed", "share", "warning", "prompt"],
    },
    {
        id: "interaction.contextMeterLookahead",
        type: "check",
        labelKey: "contextMeterLookahead",
        helpKey: "contextMeterLookahead",
        bindKey: "contextMeterLookahead",
        condition: (ctx) => ctx.settings.ui.contextMeter,
        keywords: ["context", "memory", "hypa", "summary", "background", "lookahead", "하이파", "하이파 V3"],
    },
];

/** The page heading, above the sections. */
export const interactionSettingsHeader: SettingItem[] = itemsById(interactionSettingsItems, ["interaction.header"]);

export const interactionSettingsSections: SettingSection[] = [
    {
        id: "interaction.input",
        labelKey: "settingsSectionInput",
        items: itemsById(interactionSettingsItems, [
            "acc.sendWithEnter",
            "interaction.sendKeyMobile",
            "acc.useLegacyMacOSCtrlHotkeys",
            "interaction.loreBudgetStop",
            "interaction.generationProgressWindow",
            "interaction.progressIndicatorPosition",
        ]),
    },
    {
        id: "interaction.messageEditing",
        labelKey: "settingsSectionMessageEditing",
        items: itemsById(interactionSettingsItems, [
            "acc.clickToEdit",
            "acc.enableBlockPartialEdit",
            "acc.enableDragPartialEdit",
            "acc.longPressToPopupEditor",
            "acc.disableAutoPopupMessageEditor",
            "acc.askRemoval",
            "acc.instantRemove",
            "acc.swipe",
        ]),
    },
    {
        id: "interaction.chatNavigation",
        labelKey: "settingsSectionChatNavigation",
        items: itemsById(interactionSettingsItems, [
            "acc.botSettingAtStart",
            "acc.showMenuChatList",
            "acc.sideMenuRerollButton",
            "acc.goCharacterOnImport",
            "acc.createFolderOnBranch",
            "acc.newChatBinding",
            "adv.scrollToActive",
            "adv.bookmark",
            "interaction.chatNavStyle",
        ]),
    },
    {
        id: "interaction.contextMeter",
        labelKey: "settingsSectionContextMeter",
        descriptionKey: "settingsSectionContextMeterDesc",
        items: itemsById(interactionSettingsItems, [
            "interaction.contextMeterEnabled",
            "interaction.contextMeterTurnUnit",
            "interaction.contextMeterFixedWarn",
            "interaction.contextMeterLookahead",
        ]),
    },
];
