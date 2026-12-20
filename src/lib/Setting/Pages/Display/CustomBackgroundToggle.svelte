<script lang="ts">
    import { settings } from "src/ts/storage/settingsViews.svelte";
    import { language } from "src/lang";
    import { saveImage } from "src/ts/storage/database.svelte";
    import { selectSingleFile } from "src/ts/util";
    import { alertError } from "src/ts/alert";
    import { onDestroy } from "svelte";
    import Check from "src/lib/UI/GUI/CheckInput.svelte";

    /** Shows the box checked while an image is picked and saved; the synced setting holds only a saved image key. */
    let uploading = $state(false);
    // Turning the toggle off, another pick and unmounting each make a pending pick stale.
    let generation = 0;
    onDestroy(() => generation++);

    async function pickBackground() {
        const current = ++generation;
        uploading = true;
        try {
            const file = await selectSingleFile(["png", "webp", "gif"]);
            if (!file || current !== generation) return;
            const key = await saveImage(file.data);
            if (current !== generation) return;
            settings.ui.customBackground = key;
        } catch (error) {
            if (current === generation) alertError(error instanceof Error ? error : String(error));
        } finally {
            if (current === generation) uploading = false;
        }
    }

    function clearBackground() {
        generation++;
        uploading = false;
        settings.ui.customBackground = "";
    }
</script>

<!-- No top margin: the field above it in Display's Colors & typography section ends with its own 1rem. -->
<div class="flex items-center">
    <Check
        check={uploading || settings.ui.customBackground !== ""}
        onChange={(check) => {
            if (check) void pickBackground();
            else clearBackground();
        }}
        name={language.useCustomBackground}
    />
</div>
