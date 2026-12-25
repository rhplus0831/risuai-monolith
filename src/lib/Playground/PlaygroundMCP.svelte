<script lang="ts">
    import TextAreaInput from "../UI/GUI/TextAreaInput.svelte";
    import Button from "../UI/GUI/Button.svelte";
    import { type MCPToolWithURL, callMCPTool, getMCPMeta, getMCPTools, initializeMCPs } from "src/ts/process/mcp/mcp";
    import { alertError, alertMd } from "src/ts/alert";

    /**
     * The Playground's MCP page discovers servers from the selected chat's modules, without a
     * request chat. `callMCPTool` in `src/ts/process/mcp/mcp.ts` dispatches through `callTool`,
     * not `callToolForChat`: graph memory and RisuAccess use the tab's selection; AI access starts
     * a chatless request through `src/ts/process/mcp/aiaccess.ts`.
     * One refresh runs at a time, and a failed one keeps the metadata and tools already shown.
     */

    let metadatas = $state("");
    let tools: MCPToolWithURL[] = $state([]);
    let toolInputs: { [key: string]: string } = $state({});

    let refreshing = $state(false);

    async function refresh() {
        if (refreshing) return;
        refreshing = true;
        try {
            await initializeMCPs();
            const nextMetadatas = JSON.stringify(await getMCPMeta(), null, 4);
            const nextTools = await getMCPTools();
            metadatas = nextMetadatas;
            tools = nextTools;
        } catch (error) {
            alertError(error);
        } finally {
            refreshing = false;
        }
    }

    async function execute(name: string) {
        try {
            const x = await callMCPTool(name, JSON.parse(toolInputs[name]?.trim() || "{}"));
            alertMd(`Tool ${name} executed\n\nResponse:\n\`\`\`json\n${JSON.stringify(x, null, 2)}\n\`\`\``);
        } catch (error) {
            alertError(error);
        }
    }
</script>

<h2 class="text-4xl text-textcolor my-6 font-black relative">MCP</h2>

<span class="text-textcolor text-lg">Metadatas</span>
<TextAreaInput value={metadatas} />

<span class="text-textcolor text-lg">Tools</span>
<div class="flex flex-col gap-2">
    {#each tools as tool}
        <div class="border border-gray-300 p-2 rounded-md">
            <h3 class="text-lg font-bold">{tool.name}</h3>
            <p>{tool.description}</p>
            <div class="prose prose-gray w-full">
                <pre class="overflow-x-auto w-full">{JSON.stringify(tool.inputSchema, null, 2)}</pre>
            </div>
            <TextAreaInput bind:value={toolInputs[tool.name]} mayHoldKey placeholder="Input for this tool" />
            <Button onclick={() => execute(tool.name)}>Execute {tool.name}</Button>
        </div>
    {/each}
</div>

<Button onclick={refresh} disabled={refreshing}>Refresh</Button>
