import { language } from "src/lang";
import { defaultColorScheme } from "../../../shared/colorScheme.ts";
import { settings } from "../storage/settingsViews.svelte";

/**
 * Asks whether content of a card may use servers. A card can style, cover and even reword the page, because its fonts
 * count everywhere. So the question stands in the browser's top layer and in a closed shadow root, which takes no style
 * from the page, and it uses nothing that a page's CSS can define anew: no font but the generic ones, no variable,
 * animation or counter. Whatever the person has to read before the answer belongs in here, never beside it.
 */

/** A press counts only after the dialog was in sight this long without one. A card can ask for a double tap. */
const CALM_MS = 700;

let shown: { dialog: HTMLDialogElement; close: () => void; key: (ev: KeyboardEvent) => void } | undefined;

/** Closes the dialog without an answer. */
export function closeServerDialog(): void {
    shown?.close();
}

/** Keeps every key from the rest of the app while the dialog is open (`initHotkey`, `src/ts/hotkey.ts`). */
export function serverDialogKey(ev: KeyboardEvent): void {
    if (shown?.dialog.isConnected) shown.key(ev);
}

function readableAddress(href: string): string {
    try {
        return decodeURI(href);
    } catch {
        return href;
    }
}

function styles(): string {
    const names = ["darkbg", "textcolor", "darkBorderc", "darkbutton", "borderc"] as const;
    // As `#rrggbb`: nothing shines through, and no name of the page is looked up.
    const read = (scheme: Partial<typeof defaultColorScheme>) =>
        names.map((name) => /^#[\da-f]{6}/i.exec(scheme[name] ?? "")?.[0]);
    let scheme = settings.ui.colorScheme ?? defaultColorScheme;
    if (!read(scheme).every(Boolean)) scheme = defaultColorScheme;
    const [background, text, line, button, accent] = read(scheme);
    return `
        dialog {
            box-sizing: border-box;
            width: calc(100vw - 24px);
            max-width: 32em;
            max-height: calc(100vh - 24px);
            max-height: calc(100dvh - 24px);
            margin: auto;
            padding: 1em;
            overflow: auto;
            border: 1px solid ${line};
            border-radius: 8px;
            background: ${background}; color: ${text};
            color-scheme: ${scheme.type === "light" ? "light" : "dark"};
            font: 0.9375em/1.5 system-ui, sans-serif;
            overflow-wrap: anywhere;
        }
        dialog[open] { display: flex; flex-direction: column; gap: 0.75em; }
        dialog::backdrop { background: rgb(0 0 0 / 0.6); }
        h1, p, ul { margin: 0; }
        h1 { font-size: 1.125em; }
        ul {
            flex: 0 1 auto;
            min-height: 6em;
            padding: 0;
            overflow-y: auto;
            overscroll-behavior: contain;
            border: 1px solid ${line};
            border-radius: 6px;
            list-style: none;
        }
        li { padding: 0.5em 0.75em; }
        li + li { border-top: 1px solid ${line}; }
        label, b { display: flex; align-items: center; min-height: 2.5em; gap: 0.625em; font-weight: 600; }
        input { flex: none; width: 1.25em; height: 1.25em; margin: 0; accent-color: ${accent}; }
        li p {
            display: -webkit-box;
            overflow: hidden;
            font-size: 0.8125em;
            -webkit-box-orient: vertical;
            -webkit-line-clamp: 3;
        }
        div { display: flex; gap: 0.5em; }
        button {
            flex: 1;
            min-height: 44px;
            padding: 0.5em;
            border: 1px solid ${line};
            border-radius: 6px;
            background: ${button};
            color: inherit;
            font: inherit;
            cursor: pointer;
        }
        button + button { background: none; }
        button[aria-disabled="true"] { opacity: 0.45; cursor: default; }
        :focus-visible { outline: 2px solid ${text}; outline-offset: 2px; }
    `;
}

/** The names of the dialog's fonts in a page's `@font-face`. */
const ownFont = /^["']?(?:-webkit-)?(?:system-ui|sans-serif)["']?$/i;

/**
 * Keeps from the dialog what reaches the top layer: the zoom of `<html>`, which could leave nothing but the button in
 * sight, in Firefox its filter and in WebKit (Safari) a font under the name of a generic one. Returns the way back.
 */
function shieldFromPage(host: HTMLElement): () => void {
    const page = document.documentElement;
    const zoom = Number(getComputedStyle(page).zoom) || 1;
    host.style.setProperty("zoom", String(1 / zoom), "important");
    // The page's zoom stays as read. An animation, a delayed transition or a rule for a focus could change it later.
    const now = { animation: "none", transition: "none", filter: "none", zoom: String(zoom) };
    const fixed = Object.entries(now).map(([name, value]) => {
        const own = page.style.getPropertyValue(name);
        page.style.setProperty(name, value, "important");
        return () => page.style.setProperty(name, own);
    });
    const named = () => Array.from(document.fonts ?? []).filter(({ family }) => ownFont.test(family)).length;
    const off = Array.from(document.styleSheets).filter((sheet) => {
        const before = named();
        if (before === 0 || sheet.disabled) return false;
        sheet.disabled = true;
        if (named() === before) sheet.disabled = false;
        return sheet.disabled;
    });
    return () => {
        for (const giveBack of fixed) giveBack();
        for (const sheet of off) sheet.disabled = false;
    };
}

type ServerQuestion = {
    title: string;
    warning: string;
    /** `href`: an example of the addresses there. */
    servers: readonly { server: string; href: string }[];
    /** Whether each server has a check box. */
    choose?: boolean;
    /** The button that lets the servers in. */
    agree: string;
};

/** Resolves to the servers that the person let in, or to `undefined` without an answer. */
export function askAboutServers(question: ServerQuestion): Promise<string[] | undefined> {
    closeServerDialog();
    const host = document.createElement("div");
    // Inline and important, so no rule of the page wins. `all` leaves the text's direction out.
    host.style.cssText = "all: initial !important; direction: ltr !important; unicode-bidi: isolate !important;";
    const add = <K extends keyof HTMLElementTagNameMap>(parent: Node, name: K, text = "") => {
        const element = document.createElement(name);
        element.textContent = text;
        parent.appendChild(element);
        return element;
    };
    const root = host.attachShadow({ mode: "closed" });
    add(root, "style", styles());
    const dialog = add(root, "dialog");
    add(dialog, "h1", question.title).id = "title";
    add(dialog, "p", question.warning).id = "warning";
    dialog.setAttribute("aria-labelledby", "title");
    dialog.setAttribute("aria-describedby", "warning");

    const list = add(dialog, "ul");
    const boxes: HTMLInputElement[] = [];
    for (const { server, href } of question.servers) {
        const item = add(list, "li");
        const name = add(item, question.choose ? "label" : "b");
        if (question.choose) {
            const box = add(name, "input");
            box.type = "checkbox";
            box.checked = true;
            boxes.push(box);
        }
        add(name, "span", server);
        const example = add(
            item,
            "p",
            language.remoteMedia.example.replace("{address}", () => readableAddress(href)),
        );
        example.title = href;
    }
    const agreed = () =>
        question.servers.map(({ server }) => server).filter((_, i) => !question.choose || boxes[i].checked);

    const buttons = add(dialog, "div");
    const agree = add(buttons, "button", question.agree);
    const cancel = add(buttons, "button", language.cancel);

    let waiting = true;
    /** Whether the pointer's press began too early. Then it does not count, however late it ends. */
    let early = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const showState = () => agree.setAttribute("aria-disabled", String(waiting || agreed().length === 0));
    const wait = () => {
        if (!dialog.open) return;
        waiting = true;
        showState();
        clearTimeout(timer);
        const due = performance.now() + CALM_MS;
        timer = setTimeout(() => {
            // A page that stood still hands over only now what was pressed meanwhile.
            if (performance.now() > due + 100) return wait();
            waiting = false;
            showState();
        }, CALM_MS);
    };
    /** Whether a press comes too early. Then the wait starts anew, so that a row of presses never counts. */
    const tooEarly = () => {
        if (waiting) wait();
        return waiting;
    };
    showState();
    list.addEventListener("change", showState);

    return new Promise((resolve) => {
        const close = (answer?: string[]) => {
            // First: closing the dialog comes back here through its event.
            resolve(answer);
            clearTimeout(timer);
            if (shown?.dialog === dialog) {
                shown = undefined;
                unshield();
            }
            dialog.close();
            host.remove();
        };
        const key = (ev: KeyboardEvent) => {
            ev.stopImmediatePropagation();
            const press =
                ev.type === "keydown" && (ev.key === "Enter" || ev.key === " ") && root.activeElement === agree;
            // The browser does the rest, but not for a key that was down before or came too early.
            if (ev.repeat || (press && tooEarly())) ev.preventDefault();
        };
        dialog.addEventListener("pointerdown", () => (early = tooEarly()));
        agree.addEventListener("click", () => {
            if (!early && !tooEarly() && agreed().length > 0) close(agreed());
        });
        for (const end of ["click", "pointercancel"]) dialog.addEventListener(end, () => (early = false));
        cancel.addEventListener("click", () => close());
        // Escape and the back gesture.
        dialog.addEventListener("close", () => close());
        const unshield = shieldFromPage(host);
        shown = { dialog, close, key };
        document.documentElement.append(host);
        dialog.showModal();
        cancel.focus();
        requestAnimationFrame(() => requestAnimationFrame(wait));
    });
}
