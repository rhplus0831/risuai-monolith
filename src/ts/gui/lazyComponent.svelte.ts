import type { Component } from "svelte";

/** Reading the component starts its import. Each entry retains its own result across mounts. */
export function lazyComponent<C extends Component<any>>(load: () => Promise<{ default: C }>) {
    let component = $state.raw<C>();
    let pending: Promise<void> | undefined;
    return {
        get component() {
            if (!component && !pending) {
                pending = load()
                    .then((module) => {
                        component = module.default;
                    })
                    .catch((error: unknown) => {
                        console.error(error);
                    })
                    .finally(() => {
                        pending = undefined;
                    });
            }
            return component;
        },
    };
}
