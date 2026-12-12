/** Dispatch a single-select change. Svelte reads :checked, which happy-dom can leave stale. */
export function changeSelect(select: HTMLSelectElement, value: string): void {
    select.value = value;
    // Read the method first because happy-dom can bind it on first access.
    const query = select.querySelector.bind(select);
    const original = Object.getOwnPropertyDescriptor(select, "querySelector");
    Object.defineProperty(select, "querySelector", {
        configurable: true,
        value: (selector: string) =>
            selector === ":checked" ? (select.options[select.selectedIndex] ?? null) : query(selector),
    });
    try {
        select.dispatchEvent(new Event("change", { bubbles: true }));
    } finally {
        if (original) Object.defineProperty(select, "querySelector", original);
        else Reflect.deleteProperty(select, "querySelector");
    }
}
