<script lang="ts">
    import { language } from "src/lang";
    import { effectiveCharacter } from "src/ts/storage/characterVersions.svelte";
    import { activePreset } from "src/ts/storage/settingsViews.svelte";
    import TextInput from "../UI/GUI/TextInput.svelte";
    import NumberInput from "../UI/GUI/NumberInput.svelte";
    import Button from "../UI/GUI/Button.svelte";
    import { alertError, alertMd, alertRequestLogs, alertWait } from "src/ts/alert";
    import Accordion from "../UI/Accordion.svelte";
    import { getCharToken, getChatToken } from "src/ts/tokenizer";
    import { tokenizePreset } from "src/ts/process/prompt";

    import {
        appendMessage,
        currentChatRef,
        chatCoordinates,
        findChat,
        isActiveChat,
        mergeChatMeta,
        selectedChat,
        streamingEntry,
        type ChatRef,
    } from "src/ts/storage/chatStore.svelte";
    import TextAreaInput from "../UI/GUI/TextAreaInput.svelte";
    import { HardDriveUploadIcon, PlusIcon, TrashIcon } from "@lucide/svelte";
    import { getUserName, selectSingleFile } from "src/ts/util";
    import { previewChat, sendChat, type OpenAIChat } from "src/ts/process/index.svelte";
    import { isChatBusy } from "src/ts/process/chatStatus.svelte";
    import { loadOverrideOwner, overrideOwnerUnloaded, refuseOrphanedOverrides } from "src/ts/process/loreOverrides";
    import { checkServerJobBinding } from "src/ts/process/serverCommands";
    import { alertStore } from "src/ts/stores.svelte";
    import SelectInput from "../UI/GUI/SelectInput.svelte";
    import { applyChatTemplate, chatTemplates } from "src/ts/process/templates/chatTemplate";
    import OptionInput from "../UI/GUI/OptionInput.svelte";
    import { loadLoreBookV3Prompt } from "src/ts/process/lorebook.svelte";
    import { getModules } from "src/ts/process/modules";
    import { localSendRefusal, withheldPreviewNoteMarkdown } from "src/ts/plugins/devicePlugins";

    /**
     * The developer pane: chat variables, token counts, an autopilot that sends lines into the selected chat, and the
     * prompt and lorebook previews. Each variable row reads and writes the chat it was built for, so an edit the
     * browser commits while another chat opens stays with its own chat. The prompt preview is a server preview job
     * (`previewChat`, `src/ts/process/index.svelte.ts`) for the chat selected at the click, refused while that chat is
     * busy. The instruct preview takes the character and user names of that chat before the await, so a selection
     * change meanwhile cannot rename the result. Each preview view starts with the note on plugins withheld here
     * (`withheldPreviewNoteMarkdown`), read when the result is shown.
     */

    // The open chat's card: a chat pinned to a character version previews and counts its snapshot.
    const currentCharacter = $derived(effectiveCharacter());
    const currentChat = $derived(selectedChat());
    const chatTokenLabel = $derived(
        chatCoordinates(currentChatRef())?.partial ? language.loadedChatWindow : language.currentChat,
    );
    let previewMode = $state("chat");
    let previewJoin = $state("yes");
    let instructType = $state("chatml");
    let instructCustom = $state("");
    let lorePreviewSeq = 0;

    const preview = async () => {
        // The chat and the options as they are at the click; the result is rendered with them.
        const ref = currentChatRef();
        if (ref && isChatBusy(ref)) {
            return false;
        }
        const join = previewJoin;
        const mode = previewMode;
        const template = {
            type: instructType,
            custom: instructCustom,
            characterName: currentCharacter?.name ?? "",
            userName: getUserName(ref),
        };
        alertWait("Loading...");
        const wait = alertStore.status();
        try {
            if (join === "prompt") {
                const body = await previewChat("previewPrompt", ref ?? undefined);
                if (body !== null) {
                    showPreviewBody(body);
                }
            } else {
                const formated = await previewChat("preview", ref ?? undefined);
                if (formated !== null) {
                    await showPreviewMessages(formated, join, mode, template);
                }
            }
        } finally {
            // A refused or failed preview shows nothing; a result or an alert has replaced the wait.
            if (wait) {
                alertStore.clearStatus(wait);
            }
        }
    };

    function showPreviewBody(body: string) {
        let text = body;
        try {
            text = JSON.stringify(JSON.parse(body), null, 2);
        } catch (error) {
            // The raw body is still worth reading; its dialog waits behind this one.
            alertError(error);
        }
        let md = withheldPreviewNoteMarkdown();
        md += "### Prompt\n";
        md += "```json\n" + text.replaceAll("```", "\\`\\`\\`") + "\n```\n";
        alertMd(md);
    }

    async function showPreviewMessages(
        result: OpenAIChat[],
        join: string,
        mode: string,
        template: { type: string; custom: string; characterName: string; userName: string },
    ) {
        let md = "";
        const styledRole = {
            function: "📐 Function",
            user: "😐 User",
            system: "⚙️ System",
            assistant: "✨ Assistant",
        };

        let formated = safeStructuredClone(result);

        if (join === "yes") {
            let newFormated = [];
            let latestRole = "";

            for (let i = 0; i < formated.length; i++) {
                if (formated[i].role === latestRole) {
                    newFormated[newFormated.length - 1].content += "\n" + formated[i].content;
                } else {
                    newFormated.push(formated[i]);
                    latestRole = formated[i].role;
                }
            }

            formated = newFormated;
        }

        if (mode === "instruct") {
            const instructed = await applyChatTemplate(formated, template);

            md += withheldPreviewNoteMarkdown();
            md += "### Instruction\n";
            md += "```\n" + instructed.replaceAll("```", "\\`\\`\\`") + "\n```\n";
            alertMd(md);
            return;
        }

        md += withheldPreviewNoteMarkdown();
        for (let i = 0; i < formated.length; i++) {
            md += "### " + (styledRole[formated[i].role] ?? "🤔 Unknown role") + "\n";
            const modals = formated[i].multimodals;

            if (modals && modals.length > 0) {
                md += `> ${modals.length} non-text content(s) included\n`;
            }

            if (formated[i].thoughts && formated[i].thoughts.length > 0) {
                md += `> ${formated[i].thoughts.length} thought(s) included\n`;
            }

            if (formated[i].cachePoint) {
                md += `> Cache point\n`;
            }

            md += "```\n" + formated[i].content.replaceAll("```", "\\`\\`\\`") + "\n```\n";
        }
        alertMd(md);
    }

    let autopilot = $state([]);

    /** The selected chat's variables, each with that chat's ref: a row being removed must not follow the selection. */
    const variableRows = $derived.by(() => {
        const ref = currentChatRef();
        const variables = ref ? findChat(ref)?.scriptstate : undefined;
        return ref && variables ? Object.keys(variables).map((key) => ({ ref, key })) : [];
    });

    /** Sets one variable of `ref`'s chat (one `scriptstate` entry merged through the chat module) while it is active. */
    function setScriptVariable(ref: ChatRef, key: string, value: string | number) {
        const chat = findChat(ref);
        if (chat && isActiveChat(ref) && chat.scriptstate?.[key] !== value) {
            mergeChatMeta(ref, "scriptstate", { [key]: value });
        }
    }
</script>

<Accordion styled name={"Variables"}>
    <div class="rounded-md border border-darkborderc grid grid-cols-2 gap-2 p-2">
        {#each variableRows as { ref, key } (`${ref.chaId}\u0000${ref.chatId}\u0000${key}`)}
            {@const stored = findChat(ref)?.scriptstate?.[key]}
            <span>{key}</span>
            {#if typeof stored === "object"}
                <div class="p-2 text-center">Object</div>
            {:else if typeof stored === "string"}
                <TextInput bind:value={() => stored, (value) => setScriptVariable(ref, key, value)} />
            {:else if typeof stored === "number"}
                <NumberInput bind:value={() => stored, (value) => setScriptVariable(ref, key, value)} />
            {/if}
        {:else}
            <div class="p-2 text-center">No variables</div>
        {/each}
    </div>
</Accordion>

<Accordion styled name={"Tokens"}>
    <div class="rounded-md border border-darkborderc grid grid-cols-2 gap-2 p-2">
        {#await getCharToken(currentCharacter)}
            <span>Character Persistant</span>
            <div class="p-2 text-center">Loading...</div>
            <span>Character Dynamic</span>
            <div class="p-2 text-center">Loading...</div>
        {:then token}
            <span>Character Persistant</span>
            <div class="p-2 text-center">{token.persistant} Tokens</div>
            <span>Character Dynamic</span>
            <div class="p-2 text-center">{token.dynamic} Tokens</div>
        {/await}
        <span>{chatTokenLabel}</span>
        <div class="p-2 text-center">
            {#if streamingEntry(currentChatRef())}
                {language.streaming}
            {:else}
                {#await getChatToken(currentChat)}
                    Loading...
                {:then token}
                    {token} Tokens
                {/await}
            {/if}
        </div>
        {#if activePreset.promptTemplate}
            {#await tokenizePreset(activePreset.promptTemplate)}
                <span>Prompt Template</span>
                <div class="p-2 text-center">Loading...</div>
            {:then token}
                <span>Prompt Template</span>
                <div class="p-2 text-center">{token} Tokens</div>
            {/await}
        {/if}
    </div>
    <span class="text-sm text-textcolor2">This is a estimate. The actual token count may be different.</span>
</Accordion>

<Accordion styled name={"Autopilot"}>
    <div class="flex flex-col p-2 border border-darkborderc rounded-md">
        {#each autopilot as text, i}
            <TextAreaInput bind:value={autopilot[i]} />
        {/each}
    </div>
    <div class="flex justify-end">
        <button
            class="text-textcolor2 hover:text-textcolor"
            onclick={() => {
                autopilot.pop();
                autopilot = autopilot;
            }}
        >
            <TrashIcon />
        </button>

        <button
            class="text-textcolor2 hover:text-textcolor"
            onclick={() => {
                autopilot.push("");
                autopilot = autopilot;
            }}
        >
            <PlusIcon />
        </button>

        <button
            class="text-textcolor2 hover:text-textcolor"
            onclick={async () => {
                const selected = await selectSingleFile(["txt", "csv", "json"]);
                if (!selected) {
                    return;
                }
                const file = new TextDecoder().decode(selected.data);
                if (selected.name.endsWith(".json")) {
                    let parsed: unknown;
                    try {
                        parsed = JSON.parse(file);
                    } catch {
                        alertError(language.errors.noData);
                        return;
                    }
                    if (Array.isArray(parsed)) {
                        autopilot = parsed;
                    }
                }
                if (selected.name.endsWith(".csv")) {
                    autopilot = file.split("\n").map((x) => {
                        return x.replace(/\r/g, "").replace(/\\n/g, "\n").replace(/\\t/g, "\t").replace(/\\r/g, "\r");
                    });
                }
                if (selected.name.endsWith(".txt")) {
                    autopilot = file.split("\n");
                }
            }}
        >
            <HardDriveUploadIcon />
        </button>
    </div>
    <Button
        className="mt-2"
        onclick={async () => {
            // Each line is appended to the chat selected at the start and sent as a server job (a
            // group chat never runs: an archived group cannot be selected, and the server refuses a
            // group owner); the run stops at a send that did not go,
            // and before a line when the binding is incomplete, lore overrides are orphaned, or a plugin is
            // withheld here (the send would run without it).
            const ref = currentChatRef();
            if (!ref) {
                return;
            }
            for (const line of autopilot) {
                // The override check reads a pinned chat's version snapshot from the cache; the checks
                // after this await cover whatever it let change.
                if (overrideOwnerUnloaded(ref)) await loadOverrideOwner(ref);
                if (!findChat(ref) || isChatBusy(ref) || refuseOrphanedOverrides(ref) || !checkServerJobBinding(ref)) {
                    return;
                }
                const pluginRefusal = localSendRefusal();
                if (pluginRefusal) {
                    alertError(pluginRefusal);
                    return;
                }
                appendMessage(ref, { role: "user", data: line });
                const sent = await sendChat(-1, { target: ref });
                if (!sent) {
                    return;
                }
            }
        }}>Run</Button
    >
</Accordion>

<Accordion styled name={"Preview Prompt"}>
    <span>Type</span>
    <SelectInput bind:value={previewMode}>
        <OptionInput value="chat">Chat</OptionInput>
        <OptionInput value="instruct">Instruct</OptionInput>
    </SelectInput>
    {#if previewMode === "instruct"}
        <span>Instruction Type</span>
        <SelectInput bind:value={instructType}>
            {#each Object.keys(chatTemplates) as template}
                <OptionInput value={template}>{template}</OptionInput>
            {/each}
            <OptionInput value="jinja">Custom Jinja</OptionInput>
        </SelectInput>
        {#if instructType === "jinja"}
            <span>Custom Jinja</span>
            <TextAreaInput bind:value={instructCustom} />
        {/if}
    {/if}
    <span>Join</span>
    <SelectInput bind:value={previewJoin}>
        <OptionInput value="yes">With Join</OptionInput>
        <OptionInput value="no">Without Join</OptionInput>
        <OptionInput value="prompt">As Request</OptionInput>
    </SelectInput>
    <Button
        className="mt-2"
        onclick={() => {
            preview();
        }}>Run</Button
    >
</Accordion>

<Accordion styled name={"Preview Lorebook"}>
    <Button
        className="mt-2"
        onclick={async () => {
            const seq = ++lorePreviewSeq;
            const lorebookResult = await loadLoreBookV3Prompt();
            if (seq !== lorePreviewSeq) return;
            const html = `
        ${lorebookResult.actives
            .map((v) => {
                return `## ${v.source}\n\n\`\`\`\n${v.prompt}\n\`\`\`\n`;
            })
            .join("\n")}
        `.trim();
            alertMd(html);
        }}>Test Lore</Button
    >
    <Button
        className="mt-2"
        onclick={async () => {
            const seq = ++lorePreviewSeq;
            const lorebookResult = await loadLoreBookV3Prompt();
            if (seq !== lorePreviewSeq) return;
            const html = `
        <table>
            <thead>
                <tr>
                    <th>Key</th>
                    <th>Source</th>
                </tr>
            </thead>
            <tbody>
                ${lorebookResult.matchLog
                    .map((v) => {
                        return `<tr>
                        <td><pre>${v.activated.trim()}</pre></td>
                        <td><pre>${v.source.trim()}</pre></td>
                    </tr>`;
                    })
                    .join("\n")}
            </tbody>
        </table>
        `.trim();
            alertMd(html);
        }}>Match Sources</Button
    >
</Accordion>

<Button
    className="mt-2"
    onclick={() => {
        const modules = getModules();
        const html = `
    ${modules
        .map((v) => {
            return `## ${v.name}\n\n\`\`\`\n${v.description}\n\`\`\`\n`;
        })
        .join("\n")}
    `.trim();
        alertMd(html);
    }}>Preview Module</Button
>

<Button
    className="mt-2"
    onclick={() => {
        alertRequestLogs();
    }}>Request Log</Button
>
