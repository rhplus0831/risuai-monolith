import "./ts/storage/database.svelte";
import App from "./App.svelte";
import { loadData } from "./ts/bootstrap";
import type { BootSnapshot } from "./ts/storage/bootCache";
import { initHotkey } from "./ts/hotkey";
import { mount } from "svelte";

/**
 * Starts the app from `src/main.ts` after diagnostics. Mount the root before installing records.
 * Hotkeys and the `#preloading` removal do not wait for the snapshot or its installation.
 */
export function startApp(snapshot: Promise<BootSnapshot>) {
    mount(App, {
        target: document.getElementById("app"),
    });
    void loadData(snapshot);
    initHotkey();
    document.getElementById("preloading").remove();
}
