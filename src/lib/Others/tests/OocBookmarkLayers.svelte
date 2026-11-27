<script lang="ts">
    import { bookmarkListOpen } from "src/ts/stores.svelte";
    import BookmarkList from "../BookmarkList.svelte";
    import OocPanel from "../OocPanel.svelte";
</script>

{#if $bookmarkListOpen}
    <BookmarkList />
{/if}
<OocPanel />
