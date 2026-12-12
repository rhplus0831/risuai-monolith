/** The opener stays pinned while the list can be scrolled far past the new form. */
export function focusNewMemoryForm(form: HTMLFieldSetElement) {
    form.scrollIntoView({ block: "start" });
    form.querySelector<HTMLElement>("input, select")?.focus({ preventScroll: true });
}
