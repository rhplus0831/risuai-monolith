import { settings, type PresetScope } from "../../storage/settingsViews.svelte";
import { addAuthRefresh, addModule } from "src/ts/storage/collectionStore.svelte";
import { MCPClient, type JsonRPC, type MCPTool, type RPCToolCallContent } from "./mcplib";
import { getModuleMcps, type ModuleChatRef } from "../modules";
import { alertError, alertInput, alertNormal } from "src/ts/alert";
import { v4 } from "uuid";
import type { MCPClientLike } from "./internalmcp";
import { registeredCustomPluginMCPs } from "./pluginmcp";
import { waitWithSignal } from "./waitWithSignal";
import { type ChatRef, findChat, mergeChatMeta } from "src/ts/storage/chatStore.svelte";
import { TAB_MCP_IDENTIFIERS } from "../../../../shared/jobs.ts";
import { shortenMcpAddress } from "../../../../shared/logRedaction.ts";
import type { PluginCallContext } from "../../plugins/apiV3/pluginContext";

/**
 * The tab's MCP registry: `MCPs` offers tools; `callOnlyMCPs` keeps tools callable without offering
 * them. `internal:risuai` is call-only unless a module or `additionalMCPs` names it. Tool names are
 * global: the first matching client wins. Client lifetime while in use is governed by `leases` below.
 * Each `syncMCPs` resolves `plugin:` clients from the current registration, including replacements.
 * Server jobs use `server/src/mcp/jobTools.ts` rather than this registry; the two tab clients are
 * shared through `readyTabClient` with callbacks in `src/ts/network/jobChannel.ts`.
 */

/** Shared by a tab request's callbacks and the requests they start, independent of the chat and registry. */
export type McpRequestState = { runLLMActive: boolean };

export type MCPToolWithURL = MCPTool & {
    mcpURL: string;
};

export const MCPs: Record<string, MCPClient | MCPClientLike> = {};
export const callOnlyMCPs: Record<string, MCPClient | MCPClientLike> = {};
const callOnlyMCPUrls = ["internal:risuai"];

/**
 * The internal MCPs that live in the tab also for a server job (`TAB_MCP_IDENTIFIERS`): one instance
 * each for both paths (the browser registry below and a job's `mcpList`/`mcpTool` callbacks), so a
 * directory is picked once. The registry's cleanup drops its own reference only.
 */
const tabClients = new Map<string, Promise<MCPClientLike>>();
const tabHandshakes = new Map<string, Promise<unknown>>();

function tabClient(identifier: string): Promise<MCPClientLike> {
    let created = tabClients.get(identifier);
    if (!created) {
        created =
            identifier === "internal:fs"
                ? import("./filesystemclient").then(({ FileSystemClient }) => new FileSystemClient())
                : import("./googlesearchclient").then(({ GoogleSearchClient }) => new GoogleSearchClient());
        tabClients.set(identifier, created);
        created.catch(() => tabClients.delete(identifier));
    }
    return created;
}

/** Cancelling a caller leaves the shared import and first-use prompt available to other callers. */
export async function readyTabClient(identifier: string, signal?: AbortSignal): Promise<MCPClientLike> {
    signal?.throwIfAborted();
    const client = await waitWithSignal(tabClient(identifier), signal);
    signal?.throwIfAborted();
    let handshake = tabHandshakes.get(identifier);
    if (!handshake) {
        handshake = client.checkHandshake().finally(() => tabHandshakes.delete(identifier));
        tabHandshakes.set(identifier, handshake);
    }
    await waitWithSignal(handshake, signal);
    signal?.throwIfAborted();
    return client;
}

type AnyMCPClient = MCPClient | MCPClientLike;

/**
 * Consumers using a client now (a tool listing or a tool call, `syncMCPs` with `held`): an
 * initialization for another chat does not destroy a client in use; it is destroyed when its last
 * consumer ends.
 */
const leases = new Map<AnyMCPClient, number>();
const destroyWhenFree = new Map<AnyMCPClient, string>();
/** The same remote identifier may be requested while it is connecting or pruned but still leased. */
const remotes = new Map<string, MCPClient>();

function retire(key: string, client: AnyMCPClient) {
    if (leases.has(client)) {
        destroyWhenFree.set(client, key);
        return;
    }
    destroyWhenFree.delete(client);
    if (remotes.get(key) === client) remotes.delete(key);
    client.destroy();
}

function takeLease(client: AnyMCPClient, held: Set<AnyMCPClient>) {
    if (held.has(client)) return;
    leases.set(client, (leases.get(client) ?? 0) + 1);
    held.add(client);
}

function releaseLeases(held: ReadonlySet<AnyMCPClient>) {
    for (const client of held) {
        const count = (leases.get(client) ?? 1) - 1;
        if (count > 0) {
            leases.set(client, count);
            continue;
        }
        leases.delete(client);
        const key = destroyWhenFree.get(client);
        if (key !== undefined) retire(key, client);
    }
}

/**
 * Connects the MCP servers of `chatRef`'s modules (default: the selected chat's), plus `additionalMCPs`.
 * A `stdio:` JSON entry with `url` connects remotely at that URL; local `command`/`args` entries
 * are unsupported. Invalid JSON or an entry without a truthy `url` rejects this initialization;
 * that parsing error escapes rather than being logged and skipped. Remote URLs must start with
 * `http://` or `https://`; an invalid prefix or failed remote handshake is logged and skipped.
 */
export async function initializeMCPs(additionalMCPs?: string[], chatRef?: ModuleChatRef) {
    await syncMCPs(additionalMCPs, chatRef);
}

/**
 * `initializeMCPs`, answering this call's own clients (the servers of `chatRef`'s modules, the
 * additional ones, and the call-only ones), whatever another chat's initialization does to the
 * shared registry meanwhile. With `held`, each client is leased as soon as it is known (release with
 * `releaseLeases(held)`), so no other initialization destroys it while this caller uses it.
 */
async function syncMCPs(
    additionalMCPs: string[] | undefined,
    chatRef: ModuleChatRef,
    held?: Set<AnyMCPClient>,
    signal?: AbortSignal,
): Promise<{ active: Record<string, AnyMCPClient>; callOnly: Record<string, AnyMCPClient> }> {
    const own: Record<string, AnyMCPClient> = {};
    const keep = (mcp: string) => {
        const client = MCPs[mcp];
        if (client && !own[mcp]) {
            own[mcp] = client;
            if (held) {
                takeLease(client, held);
            }
        }
    };
    // Distinct modules can name the same server. Retry a failed handshake on the next discovery.
    const mcpUrls = new Set(getModuleMcps(chatRef));
    for (const mcp of additionalMCPs ?? []) {
        mcpUrls.add(mcp);
    }
    const callOnlyMCPUrlsThatIsNotInDefault: string[] = [];
    for (const mcp of callOnlyMCPUrls) {
        if (!mcpUrls.has(mcp)) {
            mcpUrls.add(mcp);
            callOnlyMCPUrlsThatIsNotInDefault.push(mcp);
        }
    }
    // An earlier module can block while another chat prunes a later server. Lease ready
    // remotes before the first await, but still publish and route them in module order.
    if (held && remotes.size) {
        for (const mcp of mcpUrls) {
            const client = remotes.get(mcp);
            if (client?.initialized) takeLease(client, held);
        }
    }
    for (const mcp of mcpUrls) {
        signal?.throwIfAborted();
        if (mcp.startsWith("plugin:")) {
            // Resolve every time: reloads can replace or remove a plugin's registered client.
            const client = registeredCustomPluginMCPs.get(mcp);
            if (client) {
                MCPs[mcp] = client;
                keep(mcp);
                await client.checkHandshake();
            } else {
                delete MCPs[mcp];
            }
            continue;
        }
        keep(mcp);
        if (!MCPs[mcp]) {
            let mcpUrl = mcp;

            if (mcp.startsWith("internal:")) {
                switch (mcp) {
                    case "internal:fs":
                    case "internal:googlesearch": {
                        // A cancelled picker or prompt must leave the next discovery free to retry.
                        MCPs[mcp] = await readyTabClient(mcp, signal);
                        keep(mcp);
                        continue;
                    }
                    case "internal:risuai": {
                        const { RisuAccessClient } = await import("./risuaccess");
                        MCPs[mcp] = new RisuAccessClient();
                        break;
                    }
                    case "internal:aiaccess": {
                        const { AIAccessClient } = await import("./aiaccess");
                        MCPs[mcp] = new AIAccessClient();
                        break;
                    }
                    case "internal:graphmem": {
                        const { GraphMemClient } = await import("./graphmem");
                        MCPs[mcp] = new GraphMemClient();
                        break;
                    }
                    case "internal:dice": {
                        const { DiceClient } = await import("./dice");
                        MCPs[mcp] = new DiceClient();
                        break;
                    }
                }

                keep(mcp);
                await own[mcp]?.checkHandshake();
                continue;
            }

            if (mcp.startsWith("stdio:")) {
                const MCPJSON = mcp.slice("stdio:".length);
                try {
                    const MCPData = JSON.parse(MCPJSON);
                    if (MCPData.url) {
                        mcpUrl = MCPData.url;
                    } else if (MCPData.command && MCPData.args) {
                        throw new Error("stdio MCPs are not supported");
                    } else {
                        throw new Error("MCP JSON does not contain a valid URL");
                    }
                } catch (error) {
                    throw new Error(`Failed to parse MCP JSON: ${error}`);
                }
            }

            try {
                if (!mcpUrl.startsWith("https://") && !mcpUrl.startsWith("http://")) {
                    throw new Error("Invalid MCP URL");
                }
                let client = remotes.get(mcp);
                if (!client) {
                    client = new MCPClient(mcpUrl);
                    client.registerRefreshToken = (arg) => addAuthRefresh({ url: mcp, ...arg });
                    client.getRefreshToken = async () => settings.authRefreshes.find((refresh) => refresh.url === mcp);
                    remotes.set(mcp, client);
                }
                // checkHandshake shares the connection while each waiter retains its own signal.
                // Publish only on success, retiring a failed attempt when its last waiter leaves.
                const connecting = new Set<AnyMCPClient>();
                takeLease(client, connecting);
                try {
                    await client.checkHandshake(signal);
                    signal?.throwIfAborted();
                    destroyWhenFree.delete(client);
                    MCPs[mcp] = client;
                    keep(mcp);
                } finally {
                    if (MCPs[mcp] !== client) retire(mcp, client);
                    releaseLeases(connecting);
                }
            } catch (error) {
                signal?.throwIfAborted();
                console.error(`MCP: Failed to initialize MCP at ${mcp}:`, error);
            }
        }
    }

    for (const key of Object.keys(MCPs)) {
        if (!mcpUrls.has(key)) {
            // A shared tab client stays as it is for a server job that uses it: only this reference
            // goes. A client another call is using is destroyed when that call ends.
            if (!TAB_MCP_IDENTIFIERS.includes(key)) {
                retire(key, MCPs[key]);
            }
            delete MCPs[key];
        }
    }

    for (const mcp of callOnlyMCPUrlsThatIsNotInDefault) {
        if (MCPs[mcp]) {
            callOnlyMCPs[mcp] = MCPs[mcp];
            delete MCPs[mcp];
        }
    }
    const active: Record<string, AnyMCPClient> = {};
    const callOnly: Record<string, AnyMCPClient> = {};
    for (const [mcp, client] of Object.entries(own)) {
        (callOnlyMCPUrlsThatIsNotInDefault.includes(mcp) ? callOnly : active)[mcp] = client;
    }
    return { active, callOnly };
}

/** Lists the chat's MCP tools with clients leased until completion or caller cancellation. */
export async function getMCPTools(
    additionalMCPs?: string[],
    chatRef?: ModuleChatRef,
    context?: PluginCallContext,
    signal?: AbortSignal,
) {
    const held = new Set<AnyMCPClient>();
    try {
        signal?.throwIfAborted();
        const { active } = await syncMCPs(additionalMCPs, chatRef, held, signal);
        const tools: MCPToolWithURL[] = [];
        for (const [key, client] of Object.entries(active)) {
            signal?.throwIfAborted();
            const t = (await client.getToolList(key.startsWith("plugin:") ? context : undefined, signal)).map(
                (tool) => {
                    return {
                        ...tool,
                        mcpURL: key,
                    };
                },
            );

            tools.push(...t);
        }
        signal?.throwIfAborted();
        return tools;
    } finally {
        releaseLeases(held);
    }
}

export async function getMCPMeta(additionalMCPs?: string[]) {
    await initializeMCPs(additionalMCPs);
    const meta: Record<string, typeof MCPClient.prototype.serverInfo> = {};
    for (const key of Object.keys(MCPs)) {
        meta[key] = MCPs[key].serverInfo;
    }
    return meta;
}

/**
 * An internal client whose tools act on a chat (`internal:graphmem`, `internal:risuai`, `internal:aiaccess`): a call that
 * names its chat runs on that chat (null: none), never on the selection. `scope` is the request's
 * captured prompt and model preset, for variable defaults and nested requests.
 */
type ChatToolClient = {
    callToolForChat(
        chatRef: ChatRef | null,
        toolName: string,
        args: any,
        scope?: PresetScope,
        signal?: AbortSignal,
        state?: McpRequestState,
    ): Promise<RPCToolCallContent[]>;
};

function sameChat(a: ChatRef, b: ChatRef) {
    return a.chaId === b.chaId && a.chatId === b.chatId;
}

function isChatToolClient(client: AnyMCPClient): client is AnyMCPClient & ChatToolClient {
    return typeof (client as Partial<ChatToolClient>).callToolForChat === "function";
}

/**
 * Calls a tool on `chatRef`'s MCP servers (its own clients, leased for the call). A client whose
 * tools act on a chat runs them on `chatRef` too; without one (`undefined`, the Playground) it keeps
 * its `callTool` behavior (selection for graph memory and RisuAccess; chatless for AI access).
 */
export async function callMCPTool(
    methodName: string,
    args: any,
    chatRef?: ModuleChatRef,
    context?: PluginCallContext,
    signal?: AbortSignal,
    state?: McpRequestState,
): Promise<RPCToolCallContent[]> {
    const held = new Set<AnyMCPClient>();
    try {
        signal?.throwIfAborted();
        const { active, callOnly } = await syncMCPs(undefined, chatRef, held, signal);
        const combinedMCPs = { ...active, ...callOnly };
        for (const key of Object.keys(combinedMCPs)) {
            const client = combinedMCPs[key];
            const isPlugin = key.startsWith("plugin:");
            signal?.throwIfAborted();
            const tools = await client.getToolList(isPlugin ? context : undefined, signal);
            signal?.throwIfAborted();
            const tool = tools.find((t) => t.name === methodName);
            if (tool) {
                if (isPlugin) {
                    return await client.callTool(methodName, args, context, signal);
                }
                if (chatRef !== undefined && isChatToolClient(client)) {
                    // The context's preset is the request's when it was captured for the same chat.
                    const scope =
                        context && chatRef && sameChat(context.chatRef, chatRef)
                            ? { presetId: context.presetId, modelPresetId: context.modelPresetId }
                            : undefined;
                    return await client.callToolForChat(chatRef, methodName, args, scope, signal, state);
                }
                return await client.callTool(methodName, args, undefined, signal);
            }
        }
    } finally {
        releaseLeases(held);
    }
    return [
        {
            type: "text",
            text: `Tool ${methodName} not found on any MCP`,
        },
    ];
}

//Currently just a wrapper for getMCPTools, but can be extended later for more than MCPs
/** The tools for a request of `chatRef`'s chat (default: the selected chat; its modules choose the MCP servers). */
export async function getTools(chatRef?: ModuleChatRef, context?: PluginCallContext, signal?: AbortSignal) {
    return await getMCPTools(undefined, chatRef, context, signal);
}

//Currently just a wrapper for callMCPTool, but can be extended later for more than MCPs
export async function callTool(
    methodName: string,
    args: any,
    chatRef?: ModuleChatRef,
    context?: PluginCallContext,
    signal?: AbortSignal,
    state?: McpRequestState,
) {
    return await callMCPTool(methodName, args, chatRef, context, signal, state);
}

/**
 * The import prompt checks literal `https:`, `http://localhost`, `http://127`, `internal:`,
 * `stdio:`, and `plugin:` string prefixes, not parsed hosts (`http://localhost.example` passes).
 * A `stdio:` entry can wrap any URL `initializeMCPs` accepts. Accepted input still has to pass
 * initialization and yield server metadata before a module is saved.
 */
export async function importMCPModule() {
    const x = await alertInput("Please enter the URL of the MCP module to import:", [
        ["internal:aiaccess", "LLM Call Client (internal:aiaccess)"],
        ["internal:risuai", "Risu Access Client (internal:risuai)"],
        ["internal:fs", "File System Client (internal:fs)"],
        ["internal:googlesearch", "Google Search Client (internal:googlesearch)"],
        ["internal:dice", "Dice Tool Client (internal:dice)"],
        ["internal:graphmem", "Graph Memory Client (internal:graphmem)"],
        ["https://mcp.paypal.com/sse", "PayPal MCP (https://mcp.paypal.com/sse)"],
        ["https://mcp.linear.app/sse", "Linear MCP (https://mcp.linear.app/sse)"],
        ["https://rag-mcp-2.whatsmcp.workers.dev/sse", "OneContext MCP (https://rag-mcp-2.whatsmcp.workers.dev/sse)"],
        ["https://browser.mcp.cloudflare.com/sse", "Cloudflare Browser MCP (https://browser.mcp.cloudflare.com/sse)"],
        ["https://mcp.deepwiki.com/mcp", "DeepWiki MCP (https://mcp.deepwiki.com/mcp)"],
    ]);

    if (
        !x.startsWith("http://localhost") &&
        !x.startsWith("http://127") &&
        !x.startsWith("https:") &&
        !x.startsWith("internal:") &&
        !x.startsWith("stdio:") &&
        !x.startsWith("plugin:")
    ) {
        alertError("Invalid URL");
        return;
    }
    try {
        const metas = await getMCPMeta([x]);
        const meta = metas[x];
        if (!meta) {
            alertError("MCP module not found or invalid URL");
            return;
        }
        addModule({
            name: meta.serverInfo.name,
            // The description shows in the module list and cannot be edited there; the address can hold a key.
            description: "MCP from " + shortenMcpAddress(x),
            mcp: {
                url: x,
            },
            id: v4(),
            lorebook: [
                {
                    comment: "MCP Info",
                    bookVersion: 2,
                    content: `@@mcp\n\n<MCP Info>Name:${meta.serverInfo.name}\nVersion:${meta.serverInfo.version}\nInst:${meta.instructions ?? "None"}</MCP Info>`,
                    key: "",
                    alwaysActive: true,
                    secondkey: "",
                    insertorder: 0,
                    mode: "normal",
                    selective: false,
                },
            ],
        });
        alertNormal(`MCP module imported successfully!\nName: ${meta.serverInfo.name}`);
    } catch (error) {
        alertError(error);
    }
}

export type toolCallData = {
    call: {
        id: string;
        name: string;
        arg: any;
    };
    response: RPCToolCallContent[];
};

let droppedLogged = false;

/**
 * Remembers a tool call and gives its marker. It is stored with the request's chat (`chat.toolCalls`),
 * where the server reads it too; a request without a chat, or whose chat is gone, remembers nothing
 * and logs the warning once per tab. `mergeChatMeta` in `src/ts/storage/chatStore.svelte.ts` adds the
 * entry without replacing calls another device added (the same id remains last writer wins).
 */
export async function encodeToolCall(call: toolCallData, chatRef?: ChatRef | null) {
    call.call.id = call.call.id || v4();
    if (chatRef && findChat(chatRef)) {
        mergeChatMeta(chatRef, "toolCalls", { [call.call.id]: call });
    } else if (!droppedLogged) {
        droppedLogged = true;
        console.warn("[MCP] A tool call without a chat is not remembered");
    }
    return `<tool_call>${call.call.id}\uf100${call.call.name}</tool_call>\n\n`;
}

/**
 * The remembered call a marker (whole, or its inner text) stands for, from the chat's own record
 * (`chatRef`). The browser's former LocalForage store `mcp-tool-calls` is never read or migrated:
 * a marker remembered there (before calls were stored with the chat, or without a chat) no longer
 * resolves.
 */
export async function decodeToolCall(text: string, chatRef?: ChatRef | null): Promise<toolCallData | undefined> {
    text = text.trim();
    if (text.startsWith("<tool_call>")) {
        // The opening tag is cut off (the end bound used to be 0, which emptied the text).
        text = text.slice("<tool_call>".length).trim();
    }
    if (text.endsWith("</tool_call>")) {
        text = text.slice(0, -"</tool_call>".length).trim();
    }
    const [callId] = text.split("\uf100");
    if (!callId) {
        return undefined;
    }
    const stored = chatRef ? findChat(chatRef)?.toolCalls : undefined;
    if (stored && Object.hasOwn(stored, callId)) {
        return JSON.parse(JSON.stringify(stored[callId])) as toolCallData;
    }
    return undefined;
}
