/** A stationary primary press runs the hold action instead of the control's ordinary click. */
export function longpress(node: HTMLElement, callback: (e: MouseEvent) => void) {
    let pending: AbortController | undefined;
    let held = false;

    function cancel() {
        pending?.abort();
        pending = undefined;
    }

    function start(event: PointerEvent) {
        held = false;
        if (!event.isPrimary || event.button !== 0) return;
        pending = new AbortController();
        const options = { capture: true, signal: pending.signal };
        window.addEventListener("pointerdown", cancel, options);
        window.addEventListener("pointerup", cancel, options);
        window.addEventListener("pointercancel", cancel, options);
        window.addEventListener("blur", cancel, { signal: pending.signal });
        window.addEventListener(
            "pointermove",
            (move) => {
                if (move.pointerId !== event.pointerId) return;
                // Allow slight finger drift without treating a scroll as a hold.
                const distance = Math.hypot(move.clientX - event.clientX, move.clientY - event.clientY);
                if (event.pointerType === "mouse" || distance >= 8) cancel();
            },
            options,
        );
        const timer = window.setTimeout(() => {
            cancel();
            held = true;
            callback(event);
        }, 500);
        pending.signal.addEventListener("abort", () => window.clearTimeout(timer));
    }

    function suppressReleaseClick(event: MouseEvent) {
        if (!held || event.detail === 0) return;
        held = false;
        event.preventDefault();
        event.stopImmediatePropagation();
    }

    node.addEventListener("pointerdown", start);
    node.addEventListener("click", suppressReleaseClick, true);
    return {
        destroy: () => {
            cancel();
            node.removeEventListener("pointerdown", start);
            node.removeEventListener("click", suppressReleaseClick, true);
        },
    };
}
