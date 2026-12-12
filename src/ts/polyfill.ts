import { Buffer as BufferPolyfill } from "buffer";
import { polyfill as dragPolyfill } from "mobile-drag-drop";
import { scrollBehaviourDragImageTranslateOverride } from "mobile-drag-drop/scroll-behaviour";
import rfdc from "rfdc";
import { isIOS } from "./platform";

/**
 * This module installs `safeStructuredClone` and replaces the global `Buffer`. The build targets have native streams.
 * On iOS or without native drag and drop, it applies `mobile-drag-drop`. Errors during detection or installation
 * are ignored and partial effects remain. `src/main.ts` imports this module first so the globals are available
 * before the app graph loads. `src/vite-env.d.ts` declares `Buffer` and `safeStructuredClone`.
 */

const rfdcClone = rfdc({
    circles: false,
});
/**
 * A deep clone that also takes what `structuredClone` refuses (for example a function, or a proxy such as a `$state`
 * value); that fallback (`rfdc`) does not support circular references.
 */
export function safeStructuredClone<T>(data: T): T {
    try {
        return structuredClone(data);
    } catch (error) {
        return rfdcClone(data);
    }
}

try {
    const testDom = document.createElement("div");
    const supports = "draggable" in testDom || ("ondragstart" in testDom && "ondrop" in testDom);
    testDom.remove();

    if (!supports || isIOS()) {
        globalThis.polyfilledDragDrop = true;
        dragPolyfill({
            // use this to make use of the scroll behaviour
            dragImageTranslateOverride: scrollBehaviourDragImageTranslateOverride,
            holdToDrag: 400,
            forceApply: true,
        });
    }
} catch (error) {}

globalThis.safeStructuredClone = safeStructuredClone;

globalThis.Buffer = BufferPolyfill;
