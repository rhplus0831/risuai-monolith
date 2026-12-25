import { settings } from "../storage/settingsViews.svelte";
import { get, writable } from "svelte/store";
import { downloadFile } from "../globalApi.svelte";
import { BufferToText, selectSingleFile } from "../util";
import { alertError } from "../alert";
import { CustomCSSStore, SafeModeStore } from "../stores.svelte";
import type { ColorScheme } from "../../../shared/settings.ts";
import { defaultColorScheme } from "../../../shared/colorScheme.ts";
import { updateSettings } from "../storage/collectionStore.svelte";

export type { ColorScheme } from "../../../shared/settings.ts";

export { defaultColorScheme };

const colorShemes = {
    default: defaultColorScheme,
    dark: {
        bgcolor: "#1a1a1a",
        darkbg: "#141414",
        borderc: "#525252",
        selected: "#3d3d3d",
        draculared: "#ff5555",
        textcolor: "#f5f5f5",
        textcolor2: "#a3a3a3",
        darkBorderc: "#404040",
        darkbutton: "#2e2e2e",
        type: "dark",
    },
    light: {
        bgcolor: "#ffffff",
        darkbg: "#f0f0f0",
        borderc: "#0f172a",
        selected: "#e0e0e0",
        draculared: "#ff5555",
        textcolor: "#0f172a",
        textcolor2: "#64748b",
        darkBorderc: "#d1d5db",
        darkbutton: "#e5e7eb",
        type: "light",
    },
    cherry: {
        bgcolor: "#450a0a",
        darkbg: "#7f1d1d",
        borderc: "#ea580c",
        selected: "#d97706",
        draculared: "#ff5555",
        textcolor: "#f8f8f2",
        textcolor2: "#fca5a5",
        darkBorderc: "#92400e",
        darkbutton: "#b45309",
        type: "dark",
    },
    galaxy: {
        bgcolor: "#0f172a",
        darkbg: "#1f2a48",
        borderc: "#8be9fd",
        selected: "#457b9d",
        draculared: "#ff5555",
        textcolor: "#f8f8f2",
        textcolor2: "#8be9fd",
        darkBorderc: "#457b9d",
        darkbutton: "#1f2a48",
        type: "dark",
    },
    nature: {
        bgcolor: "#1b4332",
        darkbg: "#2d6a4f",
        borderc: "#a8dadc",
        selected: "#4d908e",
        draculared: "#ff5555",
        textcolor: "#f8f8f2",
        textcolor2: "#4d908e",
        darkBorderc: "#457b9d",
        darkbutton: "#2d6a4f",
        type: "dark",
    },
    ocean: {
        bgcolor: "#0b1f2a",
        darkbg: "#08202b",
        borderc: "#38bdf8",
        selected: "#164e63",
        draculared: "#fb7185",
        textcolor: "#e6f6fb",
        textcolor2: "#8fc7d5",
        darkBorderc: "#155e75",
        darkbutton: "#0f3a4a",
        type: "dark",
    },
    aurora: {
        bgcolor: "#10201c",
        darkbg: "#152a24",
        borderc: "#5eead4",
        selected: "#315c52",
        draculared: "#fb7185",
        textcolor: "#ecfdf5",
        textcolor2: "#a7f3d0",
        darkBorderc: "#2f6f63",
        darkbutton: "#21443c",
        type: "dark",
    },
    twilight: {
        bgcolor: "#171324",
        darkbg: "#201936",
        borderc: "#c084fc",
        selected: "#3b2a5a",
        draculared: "#f43f5e",
        textcolor: "#f8f5ff",
        textcolor2: "#c4b5fd",
        darkBorderc: "#4c3575",
        darkbutton: "#2e2348",
        type: "dark",
    },
    realblack: {
        bgcolor: "#000000",
        darkbg: "#000000",
        borderc: "#6272a4",
        selected: "#44475a",
        draculared: "#ff5555",
        textcolor: "#f8f8f2",
        textcolor2: "#64748b",
        darkBorderc: "#4b5563",
        darkbutton: "#374151",
        type: "dark",
    },
    "monokai-light": {
        bgcolor: "#f8f8f2",
        darkbg: "#e8e8e3",
        borderc: "#75715e",
        selected: "#d8d8d0",
        draculared: "#f92672",
        textcolor: "#272822",
        textcolor2: "#75715e",
        darkBorderc: "#c0c0b8",
        darkbutton: "#d0d0c8",
        type: "light",
    },
    "monokai-black": {
        bgcolor: "#272822",
        darkbg: "#1e1f1a",
        borderc: "#75715e",
        selected: "#3e3d32",
        draculared: "#f92672",
        textcolor: "#f8f8f2",
        textcolor2: "#a6a68a",
        darkBorderc: "#3e3d32",
        darkbutton: "#3e3d32",
        type: "dark",
    },
    "sky-light": {
        bgcolor: "#f6fbff",
        darkbg: "#e8f3fb",
        borderc: "#0284c7",
        selected: "#d7ecf8",
        draculared: "#e11d48",
        textcolor: "#0f172a",
        textcolor2: "#516174",
        darkBorderc: "#b7d7ea",
        darkbutton: "#dbeafe",
        type: "light",
    },
    "sage-light": {
        bgcolor: "#f7faf5",
        darkbg: "#e8f0e6",
        borderc: "#3f6212",
        selected: "#d9e8d3",
        draculared: "#dc2626",
        textcolor: "#1f2933",
        textcolor2: "#586a52",
        darkBorderc: "#b7c9ad",
        darkbutton: "#dce8d6",
        type: "light",
    },
    "lavender-light": {
        bgcolor: "#f8f7ff",
        darkbg: "#ede9fe",
        borderc: "#6d28d9",
        selected: "#ddd6fe",
        draculared: "#e11d48",
        textcolor: "#1e1b4b",
        textcolor2: "#5b5680",
        darkBorderc: "#c4b5fd",
        darkbutton: "#e0e7ff",
        type: "light",
    },
    "slate-light": {
        bgcolor: "#f8fafc",
        darkbg: "#e2e8f0",
        borderc: "#334155",
        selected: "#cbd5e1",
        draculared: "#dc2626",
        textcolor: "#020617",
        textcolor2: "#475569",
        darkBorderc: "#94a3b8",
        darkbutton: "#cbd5e1",
        type: "light",
    },
    lite: {
        bgcolor: "#1f2937",
        darkbg: "#1C2533",
        borderc: "#475569",
        selected: "#475569",
        draculared: "#ff5555",
        textcolor: "#f8f8f2",
        textcolor2: "#64748b",
        darkBorderc: "#030712",
        darkbutton: "#374151",
        type: "dark",
    },
} as const;

export const ColorSchemeTypeStore = writable("dark" as "dark" | "light");

export const colorSchemePresets = colorShemes;

export const colorSchemeList = Object.keys(colorShemes) as (keyof typeof colorShemes)[];

export function changeColorScheme(colorScheme: string) {
    try {
        const scheme =
            colorScheme === "custom" ? (settings.ui.customColorScheme ?? defaultColorScheme) : colorShemes[colorScheme];
        updateSettings({ colorScheme: scheme, colorSchemeName: colorScheme });
        updateColorScheme();
        updateTextThemeAndCSS();
    } catch (error) {}
}

export function updateCustomColorScheme() {
    try {
        updateSettings({ colorScheme: settings.ui.customColorScheme ?? defaultColorScheme, colorSchemeName: "custom" });
        updateColorScheme();
        updateTextThemeAndCSS();
    } catch (error) {}
}

/** Older or imported schemes can have an unknown type. Match the default dark palette in every reader. */
function schemeType(scheme: ColorScheme) {
    return scheme.type === "light" ? "light" : "dark";
}

/**
 * Applies `settings.ui.colorScheme` to the page: the `--risu-theme-*` variables that the `src/styles.css` `@theme`
 * tokens read, and the root's inline `color-scheme`, so native controls follow the app's scheme instead of the OS
 * (`src/styles.css` declares `color-scheme: dark` on `:root` for the page before boot). Boot and the color-scheme
 * writers call this directly; remote `ui` records, UI recovery drafts, and plugin database UI writes call it
 * through `applyDisplaySettings` in `src/ts/gui/displayApply.ts`.
 */
export function updateColorScheme() {
    try {
        let colorScheme = settings.ui.colorScheme;

        if (colorScheme == null) {
            colorScheme = safeStructuredClone(defaultColorScheme);
        }

        //set css variables
        document.documentElement.style.setProperty("--risu-theme-bgcolor", colorScheme.bgcolor);
        document.documentElement.style.setProperty("--risu-theme-darkbg", colorScheme.darkbg);
        document.documentElement.style.setProperty("--risu-theme-borderc", colorScheme.borderc);
        document.documentElement.style.setProperty("--risu-theme-selected", colorScheme.selected);
        document.documentElement.style.setProperty("--risu-theme-draculared", colorScheme.draculared);
        document.documentElement.style.setProperty("--risu-theme-textcolor", colorScheme.textcolor);
        document.documentElement.style.setProperty("--risu-theme-textcolor2", colorScheme.textcolor2);
        document.documentElement.style.setProperty("--risu-theme-darkborderc", colorScheme.darkBorderc);
        document.documentElement.style.setProperty("--risu-theme-darkbutton", colorScheme.darkbutton);
        const type = schemeType(colorScheme);
        document.documentElement.style.colorScheme = type;
        ColorSchemeTypeStore.set(type);
    } catch (error) {}
}

export function changeColorSchemeType(type: "light" | "dark") {
    try {
        settings.ui.customColorScheme.type = type;
        updateCustomColorScheme();
    } catch (error) {}
}

export function exportColorScheme() {
    let json = JSON.stringify(settings.ui.customColorScheme);
    downloadFile("colorScheme.json", json);
}

export async function importColorScheme() {
    const uarray = await selectSingleFile(["json"]);
    if (uarray == null) {
        return;
    }
    const string = BufferToText(uarray.data);
    let colorScheme: ColorScheme;
    try {
        colorScheme = JSON.parse(string);
        if (
            typeof colorScheme.bgcolor !== "string" ||
            typeof colorScheme.darkbg !== "string" ||
            typeof colorScheme.borderc !== "string" ||
            typeof colorScheme.selected !== "string" ||
            typeof colorScheme.draculared !== "string" ||
            typeof colorScheme.textcolor !== "string" ||
            typeof colorScheme.textcolor2 !== "string" ||
            typeof colorScheme.darkBorderc !== "string" ||
            typeof colorScheme.darkbutton !== "string" ||
            typeof colorScheme.type !== "string"
        ) {
            alertError("Invalid color scheme");
            return;
        }
        settings.ui.customColorScheme = colorScheme;
        updateCustomColorScheme();
    } catch (e) {
        alertError("Invalid color scheme");
        return;
    }
}

/** The message colors of the built-in text color settings, by the type of the surface the text is read on. */
const textColors: Record<string, Record<"dark" | "light", Record<string, string>>> = {
    standard: {
        dark: {
            FontColorStandard: "#fafafa",
            FontColorItalic: "#8C8D93",
            FontColorBold: "#fafafa",
            FontColorItalicBold: "#8C8D93",
            FontColorQuote1: "#8BE9FD",
            FontColorQuote2: "#FFB86C",
        },
        // The pale tones of a dark scheme cannot be read on a light surface: the same hues, darker.
        light: {
            FontColorStandard: "#0f172a",
            FontColorItalic: "#57585c",
            FontColorBold: "#0f172a",
            FontColorItalicBold: "#57585c",
            FontColorQuote1: "#155e75",
            FontColorQuote2: "#9a3412",
        },
    },
    highcontrast: {
        dark: {
            FontColorStandard: "#f8f8f2",
            FontColorItalic: "#F1FA8C",
            FontColorBold: "#8BE9FD",
            FontColorItalicBold: "#FFB86C",
            FontColorQuote1: "#8BE9FD",
            FontColorQuote2: "#FFB86C",
        },
        light: {
            FontColorStandard: "#0f172a",
            FontColorItalic: "#4d5a00",
            FontColorBold: "#155e75",
            FontColorItalicBold: "#9a3412",
            FontColorQuote1: "#155e75",
            FontColorQuote2: "#9a3412",
        },
    },
};

/** The contrast of two `#rrggbb` colors; null when one of them has another notation. */
function contrast(a: string, b: string): number | null {
    if (![a, b].every((color) => /^#[0-9a-f]{6}$/i.test(color))) return null;
    const [dark, light] = [a, b]
        .map((color) => {
            const [red, green, blue] = [1, 3, 5].map((at) => {
                const channel = parseInt(color.slice(at, at + 2), 16) / 255;
                return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
            });
            return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
        })
        .sort((x, y) => x - y);
    return (light + 0.05) / (dark + 0.05);
}

/**
 * `color` as it is where it can be read on `surface` (contrast 4.5), else its nearest darker or lighter tone that can.
 * On a dark surface a contrast of 4 is enough to stay: people know these tones, and one that stays is still the page's
 * variable, which a plugin can set.
 */
function readableOn(surface: string, color: string, type: "dark" | "light"): string {
    if ((contrast(surface, color) ?? 21) >= (type === "dark" ? 4 : 4.5)) return color;
    const end = (contrast(surface, "#000000") ?? 0) > (contrast(surface, "#ffffff") ?? 0) ? 0 : 255;
    let tone = color;
    for (let step = 1; step <= 32 && (contrast(surface, tone) ?? 21) < 4.5; step++) {
        const channels = [1, 3, 5].map((at) => {
            const channel = parseInt(color.slice(at, at + 2), 16);
            return Math.round(channel + ((end - channel) * step) / 32);
        });
        tone = `#${channels.map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;
    }
    return tone;
}

/** `gray-200`, the darker end of the bubbles that Mobile Chat and CardBoard draw under every scheme. */
const bubbleColor = "#e5e7eb";
/** The Metatron theme's cards under a dark scheme: `--risu-message-card` in `src/styles.css`. */
const darkCardColor = "#121212";

/**
 * The text color that a person's CSS or custom text theme sets, as `#rrggbb` where it is written in digits or as
 * `white` or `black`; empty without one. The color picker writes eight digits for a transparent color.
 */
function ownTextColor(css: string): string {
    const themeColor = settings.ui.textTheme === "custom" ? settings.ui.customTextTheme.FontColorStandard : "";
    const color = (
        /--FontColorStandard\s*:\s*([^;}!]+)/i.exec(css)?.[1] ??
        /\.chattext(?:\s+p)?\s*(?:,[^{}]*)?\{[^}]*?(?<![-\w])color\s*:\s*([^;}!]+)/i.exec(css)?.[1] ??
        themeColor ??
        ""
    ).trim();
    const channels = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i.exec(color)?.slice(1);
    if (channels) return `#${channels.map((channel) => (+channel).toString(16).padStart(2, "0")).join("")}`;
    return color
        .replace(/^white$/i, "#fff")
        .replace(/^black$/i, "#000")
        .replace(/^(#[0-9a-f]{6})[0-9a-f]{2}$/i, "$1")
        .replace(/^#([0-9a-f])([0-9a-f])([0-9a-f])[0-9a-f]?$/i, "#$1$1$2$2$3$3");
}

/**
 * The type of the cards, and of the screen over a picture, that the app draws behind messages: the scheme's. A person's
 * own text color that reads better on the dark ones keeps them under a light scheme too, where it was chosen for them.
 * So does one that cannot be read here, like another name or `var()`: it may be light.
 */
function messageCards(customCSS: string): "dark" | "light" {
    const scheme = settings.ui.colorScheme ?? defaultColorScheme;
    const ownText = ownTextColor(customCSS);
    if (ownText && (contrast(darkCardColor, ownText) ?? 21) > (contrast(scheme.darkbg, ownText) ?? 0)) return "dark";
    return schemeType(scheme);
}

/**
 * What a message row is drawn on: the type of that surface, and the text colors that have to differ from the page's
 * there, as inline declarations. Colors a person set stay theirs: a custom text theme, and what `customCSS` declares.
 * `boxStyle` takes the labels' colors back in the message, whose boxes draw the scheme's own background. `lightTones`
 * says that the text has the app's own colors for a light surface, which do not suit a dark panel that a card draws, and
 * `darkPage` that the page around the light surface is dark, for which cards draw such panels.
 */
export function messageSurface(
    place: "bubble" | "transcript" | "bookmarks",
    customCSS: string,
): { type: "dark" | "light"; style: string; boxStyle: string; lightTones?: true; darkPage?: true } {
    const scheme = settings.ui.colorScheme ?? defaultColorScheme;
    const page = schemeType(scheme);
    let type: "dark" | "light" = page;
    const guiHTML = settings.ui.theme === "customHTML" ? settings.ui.guiHTML : "";
    // Empty where the color behind the text is not known: every color stays as it is there.
    let surface = "";
    let isPage = false;
    // CSS that gives the bubble's grays another color was written for the page's text. A rule can also name their
    // classes for something else, like a width.
    const recolored = /--color-gray-[123]00\s*:|\bgray-[123]00\b[^{}]*\{[^}]*(?:background|--tw-gradient)/;
    if (place === "bubble" && !recolored.test(customCSS.replace(/\/\*[^]*?\*\//g, ""))) {
        type = "light";
        surface = bubbleColor;
    } else if (place === "transcript" && settings.ui.theme === "metatron") {
        type = messageCards(customCSS);
        surface = type === "light" ? scheme.darkbg : darkCardColor;
    } else if (place === "transcript" && (settings.ui.theme === "waifu" || settings.ui.customBackground)) {
        type = messageCards(customCSS);
        if (type === "light" && !settings.ui.textScreenColor) {
            // The screen over a picture, which shows through: as dark as `--risu-text-screen` gets, over a black one.
            surface = scheme.bgcolor.replace(/[0-9a-f]{2}/gi, (channel) =>
                Math.round(parseInt(channel, 16) * 0.88)
                    .toString(16)
                    .padStart(2, "0"),
            );
        }
    } else if (
        place === "transcript" &&
        page === "light" &&
        (contrast(scheme.bgcolor, ownTextColor(customCSS + guiHTML)) ?? 21) < 2
    ) {
        // Nobody can read such text on the page, so the person draws a dark card or page of their own.
        type = "dark";
    } else if (
        place !== "bubble" &&
        // GUI HTML can draw a background of its own, or set the text colors itself.
        !/\bbg-|background|--FontColor/.test(guiHTML)
    ) {
        isPage = true;
        surface = place === "bookmarks" ? scheme.darkbg : scheme.bgcolor;
    }

    const colors: Record<string, string> = {};
    const text = textColors[settings.ui.textTheme];
    for (const [name, wanted] of Object.entries(text?.[type] ?? {})) {
        const color = readableOn(surface, wanted, type);
        if (color !== text[page][name]) colors[`--${name}`] = color;
    }
    // Lists and details: the gray of `prose-invert`, which `src/styles.css` replaces with this.
    const prose = readableOn(surface, "#d1d5dc", type);
    if (type === "dark" && prose !== "#d1d5dc") colors["--risu-message-prose"] = prose;
    // The row's own labels, and `darkbutton` as the chip some of them have. The ones of a dark scheme and of the page
    // are the scheme's.
    if (type !== page || (type === "light" && surface !== "" && !isPage)) {
        const labels = type === page ? scheme : colorShemes[type];
        for (const name of ["textcolor", "textcolor2", "draculared", "darkbutton"] as const) {
            const color =
                name === "darkbutton"
                    ? labels.darkbutton
                    : readableOn(surface, readableOn(labels.darkbutton, labels[name], type), type);
            if (color !== scheme[name]) colors[`--color-${name}`] = color;
        }
    }
    const names = Object.keys(colors).filter(
        (name) => !new RegExp(`${name.replace("--color", "")}\\s*:`).test(customCSS),
    );
    return {
        type,
        style: names.map((name) => `${name}: ${colors[name]};`).join(" "),
        boxStyle: names
            .filter((name) => name.startsWith("--color-"))
            .map((name) => `${name}: var(${name.replace("--color", "--risu-theme")});`)
            .join(" "),
        lightTones: (type === "light" && !!text && !/--FontColor\w+\s*:/.test(customCSS + guiHTML)) || undefined,
        darkPage: (type === "light" && page === "dark") || undefined,
    };
}

export function updateTextThemeAndCSS() {
    const root = document.querySelector(":root") as HTMLElement;
    if (!root) {
        return;
    }
    let textTheme = settings.ui.textTheme;
    const colorScheme = schemeType(settings.ui.colorScheme ?? defaultColorScheme);
    switch (textTheme) {
        case "standard":
        case "highcontrast": {
            for (const [name, color] of Object.entries(textColors[textTheme][colorScheme])) {
                root.style.setProperty(`--${name}`, color);
            }
            break;
        }
        case "custom": {
            root.style.setProperty("--FontColorStandard", settings.ui.customTextTheme.FontColorStandard);
            root.style.setProperty("--FontColorItalic", settings.ui.customTextTheme.FontColorItalic);
            root.style.setProperty("--FontColorBold", settings.ui.customTextTheme.FontColorBold);
            root.style.setProperty("--FontColorItalicBold", settings.ui.customTextTheme.FontColorItalicBold);
            root.style.setProperty("--FontColorQuote1", settings.ui.customTextTheme.FontColorQuote1 ?? "#8BE9FD");
            root.style.setProperty("--FontColorQuote2", settings.ui.customTextTheme.FontColorQuote2 ?? "#FFB86C");
            break;
        }
    }

    switch (settings.ui.font) {
        case "default": {
            root.style.setProperty("--risu-font-family", "Arial, sans-serif");
            break;
        }
        case "timesnewroman": {
            root.style.setProperty("--risu-font-family", "Times New Roman, serif");
            break;
        }
        case "custom": {
            root.style.setProperty("--risu-font-family", settings.ui.customFont);
            break;
        }
    }

    if (!get(SafeModeStore)) {
        CustomCSSStore.set(settings.ui.customCSS ?? "");
    } else {
        CustomCSSStore.set("");
    }
    const css = get(CustomCSSStore);
    root.toggleAttribute("data-light-message-cards", messageCards(css) === "light");
    // Most schemes' text cannot be read on their `borderc`, which a message's button gets while it is pointed at.
    const { borderc, textcolor } = settings.ui.colorScheme ?? defaultColorScheme;
    const own = /-(?:borderc|textcolor)\s*:/.test(css);
    const hover = own ? borderc : readableOn(textcolor, borderc, colorScheme);
    // Empty takes the variable back to `src/styles.css`, which reads the page's border color, also a plugin's.
    root.style.setProperty("--risu-button-hover", hover === borderc ? "" : hover);
}
