import { language } from "src/lang";
import { alertClear, alertError, alertNormal, alertWait, type alertData } from "src/ts/alert";
import { fetchFileSrc, getFileSrc } from "src/ts/globalApi.svelte";
import { withoutClosedMedia } from "src/ts/parser/remoteMedia";
import { escapeHtml } from "src/ts/parser/safeHtml";
import { alertStore } from "src/ts/stores.svelte";

type MessageCopy = {
    text: string | Promise<string | undefined>;
    sender: string;
    icon?: string;
    model?: string;
    render: (text: string, signal: AbortSignal) => Promise<string>;
};

const PREPARE_MS = 10_000;

async function imageData(src: string, signal: AbortSignal, quality: number) {
    signal.throwIfAborted();
    if (!src || !/^(?:https?:|data:|blob:|\/)/.test(src)) return "";
    const response = await fetchFileSrc(src.startsWith("/") ? window.location.origin + src : src, { signal });
    signal.throwIfAborted();
    if (!response.ok) return "";
    const blob = await response.blob();
    signal.throwIfAborted();
    const image = new Image();
    const url = URL.createObjectURL(blob);
    let abort: () => void;
    try {
        await new Promise<void>((resolve, reject) => {
            image.onload = () => resolve();
            image.onerror = () => reject(new Error("Image decode failed"));
            abort = () => {
                reject(signal.reason);
                image.removeAttribute("src");
            };
            signal.addEventListener("abort", abort, { once: true });
            image.src = url;
        });
        signal.throwIfAborted();
        const canvas = document.createElement("canvas");
        canvas.width = image.width;
        canvas.height = image.height;
        canvas.getContext("2d").drawImage(image, 0, 0);
        return canvas.toDataURL("image/jpeg", quality);
    } finally {
        signal.removeEventListener("abort", abort);
        URL.revokeObjectURL(url);
    }
}

async function formattedMessage(input: MessageCopy, text: string, signal: AbortSignal) {
    const body = withoutClosedMedia(await input.render(text, signal));
    signal.throwIfAborted();
    const root = document.documentElement;
    const doc = new DOMParser().parseFromString(body, "text/html");
    doc.querySelectorAll("mark").forEach((el) => {
        const d = el.getAttribute("risu-mark");
        if (d === "quote1" || d === "quote2") {
            const newEle = document.createElement("div");
            newEle.textContent = el.textContent;
            newEle.setAttribute(
                "style",
                `background: transparent; color: ${root.style.getPropertyValue("--FontColorQuote" + d.slice(-1))};`,
            );
            el.replaceWith(newEle);
            return;
        }
    });
    doc.querySelectorAll("p").forEach((el) => {
        el.setAttribute("style", `color: ${root.style.getPropertyValue("--FontColorStandard")};`);
    });
    doc.querySelectorAll("em").forEach((el) => {
        el.setAttribute("style", `font-style: italic; color: ${root.style.getPropertyValue("--FontColorItalic")};`);
    });
    doc.querySelectorAll("strong").forEach((el) => {
        el.setAttribute("style", `font-weight: bold; color: ${root.style.getPropertyValue("--FontColorBold")};`);
    });
    doc.querySelectorAll("em strong, strong em").forEach((el) => {
        el.setAttribute(
            "style",
            `font-weight: bold; font-style: italic; color: ${root.style.getPropertyValue("--FontColorItalicBold")};`,
        );
    });

    for (const img of doc.querySelectorAll("img")) {
        signal.throwIfAborted();
        let data = "";
        try {
            data = await imageData(img.getAttribute("src"), signal, 0.6);
        } catch {
            signal.throwIfAborted();
        }
        if (!data) {
            img.remove();
            continue;
        }
        img.setAttribute("src", data);
        img.setAttribute("alt", "from Risuai");
        img.setAttribute(
            "style",
            "max-width: 100%; margin: 10px auto; border-radius: 8px; box-shadow: rgba(0,0,0,0.1) 0px 2px 8px; display: block;",
        );
    }

    let avatar = "";
    if (input.icon) {
        try {
            const src = await getFileSrc(input.icon);
            signal.throwIfAborted();
            avatar = src?.startsWith("data:") ? src : await imageData(src, signal, 0.9);
        } catch {
            signal.throwIfAborted();
        }
    }

    return `<div style="font-family: 'Segoe UI', Roboto, Arial, sans-serif; color: ${root.style.getPropertyValue("--risu-theme-textcolor")}; line-height: 1.6; max-width: 600px; margin: 1rem auto; background: ${root.style.getPropertyValue("--risu-theme-bgcolor")}; border-radius: 12px; box-shadow: 0px 4px 12px rgba(0,0,0,0.15); overflow: hidden;">
<div style="padding: 20px;">
<div style="display: flex; flex-direction: column; align-items: center; margin-bottom: 1rem; text-align: center;">
    ${avatar ? `<img style="width: 80px; height: 80px; border-radius: 50%; border: 3px solid ${root.style.getPropertyValue("--risu-theme-darkborderc")}; margin-bottom: 0.75rem; object-fit: cover;" src="${escapeHtml(avatar)}" alt="profile">` : ""}
    <h3 style="color: ${root.style.getPropertyValue("--risu-theme-textcolor")}; font-weight: 600; font-size: 1.5rem; margin: 0 0 0.5rem 0;">${escapeHtml(input.sender)}</h3>
    ${input.model ? `<span style="display: inline-block; border-radius: 16px; font-size: 0.8rem; padding: 0.25rem 0.75rem; background: ${root.style.getPropertyValue("--risu-theme-darkbg")}; color: ${root.style.getPropertyValue("--risu-theme-textcolor")}; border: 1px solid ${root.style.getPropertyValue("--risu-theme-darkborderc")};">${escapeHtml(input.model)}</span>` : ""}
</div>
<div style="border-top: 1px solid ${root.style.getPropertyValue("--risu-theme-darkborderc")}; padding-top: 1rem;">
    ${doc.body.innerHTML}
</div>
<div style="text-align: center; margin-top: 1rem; padding-top: 0.75rem; border-top: 1px solid ${root.style.getPropertyValue("--risu-theme-darkborderc")};">
    <span style="font-size: 0.75rem; color: ${root.style.getPropertyValue("--risu-theme-textcolor2")}; opacity: 0.7;">From Risuai</span>
</div>
</div>
</div>`;
}

/** Start the write in the click itself. The browser waits on the item's two representations. */
export async function copyMessage(input: MessageCopy): Promise<"rich" | "plain" | undefined> {
    const clipboard = navigator.clipboard;
    if (clipboard?.write && typeof ClipboardItem === "function") {
        const controller = new AbortController();
        const { signal } = controller;
        let cancelled = false;
        let status: alertData;
        const stop = () => {
            controller.abort();
            if (status) alertClear(status);
        };
        alertWait(
            language.loading,
            (value) => (status = value),
            () => {
                cancelled = true;
                stop();
            },
        );
        // Bound the whole preparation, including providers which ignore AbortSignal.
        const timer = setTimeout(stop, PREPARE_MS);
        const interrupted = new Promise<never>((_, reject) => {
            signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
        const plainBlob = (text: string) => new Blob([text], { type: "text/plain" });
        const richBlob = async (text: string) => {
            let html: string;
            try {
                html = await Promise.race([formattedMessage(input, text, signal), interrupted]);
            } catch (error) {
                if (cancelled) throw error;
                // A slow render or image must not lose the text or require another click.
                html = `<pre>${escapeHtml(text)}</pre>`;
            }
            return new Blob([html], { type: "text/html" });
        };

        try {
            const text =
                typeof input.text === "string"
                    ? input.text
                    : Promise.race([input.text, interrupted]).then((value) => {
                          if (value === undefined) {
                              cancelled = true;
                              throw new Error("Message changed while loading");
                          }
                          return value;
                      });
            const plain = typeof text === "string" ? plainBlob(text) : text.then(plainBlob);
            const rich = typeof text === "string" ? richBlob(text) : text.then(richBlob);
            // Observe both promises even if the clipboard rejects the item without reading it.
            const write = async () => clipboard.write([new ClipboardItem({ "text/plain": plain, "text/html": rich })]);
            await Promise.all([plain, rich, write()]);
            if (cancelled) return;
            // A dialog would also dismiss a newer task's wait or progress overlay.
            const current = alertStore.status();
            if (!current || current === status) alertNormal(language.copied);
            return "rich";
        } catch {
            if (cancelled) return;
            if (signal.aborted) {
                // Text was still unavailable at the deadline, or the browser rejected the timed-out item.
                alertError(language.requestLogCopyFailed);
                return;
            }
        } finally {
            clearTimeout(timer);
            stop();
        }
    }

    try {
        const text = typeof input.text === "string" ? input.text : await input.text;
        if (text === undefined) return;
        await clipboard.writeText(text);
        return "plain";
    } catch {
        alertError(language.requestLogCopyFailed);
    }
}
