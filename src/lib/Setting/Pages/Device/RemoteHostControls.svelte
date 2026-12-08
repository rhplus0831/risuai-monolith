<script lang="ts">
    import { MonitorIcon, MonitorOffIcon, MonitorUpIcon, RefreshCwIcon } from "@lucide/svelte";
    import { language } from "src/lang";
    import CheckInput from "src/lib/UI/GUI/CheckInput.svelte";
    import { generationClientId } from "src/ts/network/generationJobs";
    import { connectedClients, hostTargets } from "src/ts/network/handoff";
    import { hostReloadPending, requestHostReload } from "src/ts/network/remoteHost";
    import { remoteSend, remoteSendHost, remoteSendFallback } from "src/ts/network/remoteSend";

    /**
     * The sending side of remote host: the switch, the host this browser sends through, and the
     * fallback. The host is chosen from the connected ones and remembered by name
     * (`remoteSendHost`). A remembered name that no connected host carries keeps its own row, so the
     * choice stays visible and can be cleared while that host is away. The empty name is both "none
     * chosen" and an unnamed host's name, so it gets no such row.
     *
     * The switch and the chosen name are separate values, and a send goes through a host only when
     * the switch is on, a name is chosen and a host with that name is connected. The line under the
     * switch says which of these holds (`data-remote-send-status`), and the chosen row carries the
     * same state as a badge (`data-host-state`). With the switch off the rows stay selectable but
     * lose their accent, so a chosen host does not read as one in use.
     *
     * Turning the switch on with no name chosen picks the connected host when there is exactly one.
     * Only that press chooses for the user: a host that connects later is left for them to pick.
     */

    const uid = $props.id();
    const selfId = generationClientId();
    const hosts = $derived(hostTargets($connectedClients, selfId));
    const chosen = $derived(hosts.find((host) => host.name === $remoteSendHost));
    const awayHost = $derived($remoteSendHost !== "" && !chosen ? $remoteSendHost : null);
    const status = $derived(!$remoteSend ? "off" : chosen ? "connected" : awayHost !== null ? "away" : "none");
    const statusText = $derived.by(() => {
        const text = language.serverJob.remoteSend;
        if (status === "off") return text.settings.statusLocal;
        if (status === "none") return text.settings.statusNoHost;
        const sentence = status === "connected" ? text.marker.connected : text.marker.disconnected;
        return sentence.replace("{host}", () => $remoteSendHost || text.unnamed);
    });

    // Whole class names, so Tailwind finds them in this file. The text stays a theme text color.
    const badges = {
        inUse: "border-success-500/50 bg-success-500/10 text-textcolor",
        off: "border-darkborderc text-textcolor2",
        away: "border-danger-500/50 bg-danger-500/10 text-textcolor",
    };
    const row = "flex flex-wrap items-center gap-2 rounded-md border px-3 py-2";
    const rowButton =
        "flex items-center gap-1 rounded-md border border-darkborderc px-2 py-1 text-left text-xs text-textcolor2 hover:bg-darkbutton hover:text-textcolor";

    function switched(on: boolean) {
        if (on && $remoteSendHost === "" && hosts.length === 1) $remoteSendHost = hosts[0].name;
    }
</script>

{#snippet choice(name: string, label: string, state: keyof typeof badges | null)}
    <label class="flex min-w-0 grow cursor-pointer flex-wrap items-center gap-2">
        <input
            type="radio"
            class="peer sr-only"
            name="{uid}-host"
            value={name}
            bind:group={$remoteSendHost}
            data-host-choice
        />
        <span
            class="flex size-4 shrink-0 items-center justify-center rounded-full border-2 peer-focus-visible:ring-2 peer-focus-visible:ring-borderc {state !==
                null && $remoteSend
                ? 'border-borderc'
                : 'border-darkborderc'}"
            class:opacity-60={!$remoteSend}
            aria-hidden="true"
        >
            {#if state !== null}
                <span class="size-2 rounded-full {$remoteSend ? 'bg-textcolor' : 'bg-textcolor2'}"></span>
            {/if}
        </span>
        <span class="min-w-0 grow break-words" class:opacity-60={!$remoteSend} data-host-name>{label}</span>
        {#if state !== null}
            <!-- With the switch off an absent host costs no send, so its badge drops the danger tint. -->
            <span
                class="rounded-full border px-2 py-0.5 text-xs {badges[$remoteSend ? state : 'off']}"
                data-host-state={state}
            >
                {state === "inUse"
                    ? language.serverJob.remoteSend.settings.stateInUse
                    : state === "off"
                      ? language.serverJob.remoteSend.settings.stateOff
                      : language.serverJob.remoteSend.settings.stateAway}
            </span>
        {/if}
    </label>
{/snippet}

<div class="flex flex-col gap-2 mt-4 text-textcolor">
    <CheckInput bind:check={$remoteSend} name={language.serverJob.remoteSend.settings.enabled} onChange={switched} />
    <p
        class="flex items-center gap-1 text-sm"
        class:text-textcolor2={status === "off"}
        role="status"
        data-remote-send-status={status}
    >
        <span
            class="shrink-0"
            class:text-success-500={status === "connected"}
            class:text-danger-500={status === "away"}
            class:text-warning-500={status === "none"}
            aria-hidden="true"
        >
            {#if status === "connected"}
                <MonitorUpIcon size={15} />
            {:else if status === "off"}
                <MonitorIcon size={15} />
            {:else}
                <MonitorOffIcon size={15} />
            {/if}
        </span>
        <span class="min-w-0 break-words">{statusText}</span>
    </p>
    <p class="text-xs text-textcolor2">{language.serverJob.remoteSend.settings.help}</p>
    <p class="mt-2" id="{uid}-hosts">{language.serverJob.remoteSend.settings.hosts}</p>
    {#if hosts.length > 0 || awayHost !== null}
        <div class="flex flex-col gap-2" role="radiogroup" aria-labelledby="{uid}-hosts">
            {#each hosts as host (host.name)}
                {@const selected = $remoteSendHost === host.name}
                <div
                    class="{row} {selected && $remoteSend
                        ? 'border-borderc ring-1 ring-borderc'
                        : 'border-darkborderc'}"
                    data-host-row
                >
                    {@render choice(
                        host.name,
                        (host.count > 1
                            ? language.serverJob.remoteSend.settings.hostTabs
                            : language.serverJob.remoteSend.settings.host
                        ).replace(/\{(name|count)\}/g, (_, field) =>
                            field === "name" ? host.name || language.serverJob.remoteSend.unnamed : String(host.count),
                        ),
                        selected ? ($remoteSend ? "inUse" : "off") : null,
                    )}
                    <button
                        type="button"
                        class="{rowButton} disabled:opacity-50"
                        disabled={$hostReloadPending.has(host.clientId)}
                        onclick={() => requestHostReload(host)}
                    >
                        <RefreshCwIcon size={12} class="shrink-0" aria-hidden="true" />
                        {$hostReloadPending.has(host.clientId)
                            ? language.serverJob.remoteHost.reloadPending
                            : language.serverJob.remoteHost.reload}
                    </button>
                </div>
            {/each}
            {#if awayHost !== null}
                <div
                    class="{row} {$remoteSend
                        ? 'border-danger-500/50 ring-1 ring-danger-500/50'
                        : 'border-darkborderc'}"
                    data-host-row
                    data-away-host
                >
                    {@render choice(awayHost, awayHost, "away")}
                    <button type="button" class={rowButton} onclick={() => ($remoteSendHost = "")}>
                        {language.serverJob.remoteSend.settings.clearHost}
                    </button>
                </div>
            {/if}
        </div>
    {:else}
        <p class="text-xs text-textcolor2">{language.serverJob.remoteSend.settings.noHosts}</p>
    {/if}
    <p class="text-xs text-textcolor2">{language.serverJob.remoteSend.settings.hostHelp}</p>
    {#if hosts.length > 0}
        <p class="text-xs text-textcolor2">{language.serverJob.remoteHost.reloadHelp}</p>
    {/if}
    <CheckInput bind:check={$remoteSendFallback} name={language.serverJob.remoteSend.settings.fallback} />
    <p class="text-xs text-textcolor2">{language.serverJob.remoteSend.settings.fallbackHelp}</p>
</div>
