import type { RisuModule } from "../../modules.ts";
import type { DeepReadonly } from "../../readonly.ts";
import {
    fieldList,
    givenFields,
    lorebookName,
    lorebookRow,
    luaEffect,
    namedEntryIndex,
    SCRIPT_TYPES,
    scriptName,
    scriptRow,
} from "./entries.ts";
import { type MCPTool, MCPToolHandler, type RisuAccessHost, type RPCToolCallContent } from "./host.ts";

type ReadModule = DeepReadonly<RisuModule>;

const moduleNotFound = (id: string): RPCToolCallContent[] => [
    {
        type: "text",
        text: `Error: Module with ID ${id} not found.`,
    },
];

/** The targets of the chat's `ReadMemory`: a module, a lore entry of it, and a regex script of it. */
const ownKey = (id: string) => ["module", id];
const loreKey = (id: string, name: string) => ["module", id, "lorebook", name];
const scriptKey = (id: string, name: string) => ["module", id, "regex", name];

/** The fields `risu-set-module-info` sets, with the types its schema declares. */
const infoFieldTypes: Record<string, "string" | "boolean"> = {
    name: "string",
    description: "string",
    enabled: "boolean",
    backgroundEmbedding: "string",
    customModuleToggle: "string",
};

/** The module tools of RisuAccess, over a `RisuAccessHost` (the tab's mirror, or a server job's store). */
export class ModuleHandler extends MCPToolHandler {
    private readonly host: RisuAccessHost;

    constructor(host: RisuAccessHost) {
        super();
        this.host = host;
    }

    private promptAccess(tool: string, action: string) {
        return this.host.confirm(tool, action);
    }

    /**
     * Writes a patch to a module a write tool resolved (and its enabled state, when given): the error
     * answer, or `null` once written (a refused value changes nothing).
     */
    private moduleWriteError(
        id: string,
        patch: Record<string, unknown>,
        enabled?: boolean,
    ): RPCToolCallContent[] | null {
        const written = this.host.updateModule(id, patch, enabled);
        if ("notFound" in written) {
            return moduleNotFound(id);
        }
        if ("error" in written) {
            return [
                {
                    type: "text",
                    text: `Error: ${written.error}`,
                },
            ];
        }
        return null;
    }

    private patchModule(
        id: string,
        patch: Record<string, unknown>,
        done: string,
        remember?: () => void,
    ): RPCToolCallContent[] {
        const error = this.moduleWriteError(id, patch);
        if (error) return error;
        remember?.();
        return [
            {
                type: "text",
                text: done,
            },
        ];
    }

    /**
     * Runs a write tool's `write` on the module with `id`: found, confirmed by the user, then found
     * again by the same id and checked again (MCP modules are not writable). `write` is synchronous
     * and runs right after that lookup, so it builds its patch from the module as it is now: a
     * module replaced while the prompt was open is patched as it is now, and a removed one answers
     * "not found".
     */
    private async writeConfirmed(
        id: string,
        tool: string,
        action: (name: string) => string,
        write: (module: ReadModule, index: number) => RPCToolCallContent[],
        locate?: (module: ReadModule) => number | RPCToolCallContent[],
    ): Promise<RPCToolCallContent[]> {
        const module = this.host.findModule(id);
        if (!module || module.mcp) {
            return moduleNotFound(id);
        }
        const target = locate?.(module);
        if (Array.isArray(target)) return target;
        if (!(await this.promptAccess(tool, action(module.name)))) {
            return [
                {
                    type: "text",
                    text: "Access denied by user.",
                },
            ];
        }
        const current = this.host.findModule(id);
        if (!current || current.mcp) {
            return moduleNotFound(id);
        }
        const index = locate?.(current) ?? -1;
        return Array.isArray(index) ? index : write(current, index);
    }

    getTools(): MCPTool[] {
        return [
            {
                description: "List installed Risuai modules (excluding MCP modules).",
                inputSchema: {
                    properties: {
                        count: {
                            default: 100,
                            description: "The maximum number of modules to return.",
                            maximum: 100,
                            type: "integer",
                        },
                        offset: {
                            description: "The number of modules to skip for pagination.",
                            type: "integer",
                        },
                    },
                    required: [],
                    type: "object",
                },
                name: "risu-list-modules",
            },
            {
                description: "Get information about a specific Risuai module.",
                inputSchema: {
                    properties: {
                        fields: {
                            description: "Specific fields to include in the result.",
                            items: {
                                enum: [
                                    "backgroundEmbedding",
                                    "customModuleToggle",
                                    "description",
                                    "enabled",
                                    "id",
                                    "lowLevelAccess",
                                    "name",
                                ],
                                type: "string",
                            },
                            type: "array",
                        },
                        id: {
                            description: "The ID of the module.",
                            type: "string",
                        },
                    },
                    required: ["id"],
                    type: "object",
                },
                name: "risu-get-module-info",
            },
            {
                description: "Set information about a specific Risuai module.",
                inputSchema: {
                    properties: {
                        data: {
                            description: "A map of fields to their new values.",
                            properties: {
                                backgroundEmbedding: { type: "string" },
                                customModuleToggle: { type: "string" },
                                description: { type: "string" },
                                enabled: { type: "boolean" },
                                name: { type: "string" },
                            },
                            type: "object",
                        },
                        id: {
                            description: "The ID of the module.",
                            type: "string",
                        },
                    },
                    required: ["data", "id"],
                    type: "object",
                },
                name: "risu-set-module-info",
            },
            {
                description: "List the lorebooks of a Risuai module.",
                inputSchema: {
                    properties: {
                        count: {
                            default: 100,
                            description: "The maximum number of lorebooks to return.",
                            maximum: 100,
                            type: "integer",
                        },
                        id: {
                            description: "The ID of the module.",
                            type: "string",
                        },
                        offset: {
                            description: "The number of lorebooks to skip for pagination.",
                            type: "integer",
                        },
                    },
                    required: ["id"],
                    type: "object",
                },
                name: "risu-list-module-lorebooks",
            },
            {
                description: "Get lorebooks with specific names from a Risuai module.",
                inputSchema: {
                    properties: {
                        id: {
                            description: "The ID of the module.",
                            type: "string",
                        },
                        names: {
                            description: "The names of the lorebooks to retrieve.",
                            items: { type: "string" },
                            type: "array",
                        },
                    },
                    required: ["id", "names"],
                    type: "object",
                },
                name: "risu-get-module-lorebook",
            },
            {
                description:
                    "Update an existing lorebook of a Risuai module, or create a new one if it does not exist.",
                inputSchema: {
                    properties: {
                        alwaysActive: {
                            default: false,
                            description: "If true, the lorebook is always active regardless of keywords.",
                            type: "boolean",
                        },
                        content: {
                            description: "The text content to be inserted into the context.",
                            type: "string",
                        },
                        id: {
                            description: "The ID of the module.",
                            type: "string",
                        },
                        keys: {
                            description: "An array of keywords that activate this lorebook.",
                            items: { type: "string" },
                            type: "array",
                        },
                        name: {
                            description: "The name of the lorebook to update.",
                            type: "string",
                        },
                        newName: {
                            description: "Optional new name for the lorebook.",
                            type: "string",
                        },
                    },
                    required: ["id", "name"],
                    type: "object",
                },
                name: "risu-set-module-lorebook",
            },
            {
                description: "Delete a lorebook from a Risuai module.",
                inputSchema: {
                    properties: {
                        id: {
                            description: "The ID of the module.",
                            type: "string",
                        },
                        name: {
                            description: "The name of the lorebook to delete.",
                            type: "string",
                        },
                    },
                    required: ["id", "name"],
                    type: "object",
                },
                name: "risu-delete-module-lorebook",
            },
            {
                description: "Get regex scripts from a Risuai module.",
                inputSchema: {
                    properties: {
                        id: {
                            description: "The ID of the module.",
                            type: "string",
                        },
                    },
                    required: ["id"],
                    type: "object",
                },
                name: "risu-get-module-regex-scripts",
            },
            {
                description:
                    "Update an existing regex script in a Risuai module, or create a new one if it does not exist.",
                inputSchema: {
                    properties: {
                        ableFlag: {
                            default: false,
                            description: 'Set to true to use the custom "flag" string.',
                            type: "boolean",
                        },
                        flag: {
                            description: 'Regex flags (e.g., "g", "i", "m") used when "ableFlag" is true.',
                            type: "string",
                        },
                        id: {
                            description: "The ID of the module.",
                            type: "string",
                        },
                        in: {
                            description: "The regex pattern to match.",
                            type: "string",
                        },
                        name: {
                            description: "The name of the script to update.",
                            type: "string",
                        },
                        newName: {
                            description: "Optional new name for the script.",
                            type: "string",
                        },
                        out: {
                            description: "The string to replace matches with.",
                            type: "string",
                        },
                        type: {
                            description: "The hook where the regex is applied.",
                            enum: SCRIPT_TYPES,
                            type: "string",
                        },
                    },
                    required: ["id", "name"],
                    type: "object",
                },
                name: "risu-set-module-regex-script",
            },
            {
                description: "Delete a regex script from a Risuai module.",
                inputSchema: {
                    properties: {
                        id: {
                            description: "The ID of the module.",
                            type: "string",
                        },
                        name: {
                            description: "The name of the regex script to delete.",
                            type: "string",
                        },
                    },
                    required: ["id", "name"],
                    type: "object",
                },
                name: "risu-delete-module-regex-script",
            },
            {
                description: "Get the Lua script from a Risuai module trigger.",
                inputSchema: {
                    properties: {
                        id: {
                            description: "The ID of the module.",
                            type: "string",
                        },
                    },
                    required: ["id"],
                    type: "object",
                },
                name: "risu-get-module-lua-script",
            },
            {
                description: "Update the Lua script of a Risuai module.",
                inputSchema: {
                    properties: {
                        code: {
                            description: "The new Lua code.",
                            type: "string",
                        },
                        id: {
                            description: "The ID of the module.",
                            type: "string",
                        },
                    },
                    required: ["code", "id"],
                    type: "object",
                },
                name: "risu-set-module-lua-script",
            },
        ];
    }

    async handle(toolName: string, args: Record<string, any>): Promise<RPCToolCallContent[] | null> {
        switch (toolName) {
            case "risu-list-modules":
                return await this.listModules(args.count, args.offset);
            case "risu-get-module-info":
                return await this.getModuleInfo(args.id, args.fields);
            case "risu-set-module-info":
                return await this.setModuleInfo(args.id, args.data);
            case "risu-list-module-lorebooks":
                return await this.listModuleLorebooks(args.id, args.count, args.offset);
            case "risu-get-module-lorebook":
                return await this.getModuleLorebook(args.id, args.names);
            case "risu-set-module-lorebook":
                return await this.setModuleLorebook(
                    args.id,
                    args.name,
                    args.content,
                    args.keys,
                    args.newName,
                    args.alwaysActive,
                );
            case "risu-delete-module-lorebook":
                return await this.deleteModuleLorebook(args.id, args.name);
            case "risu-get-module-regex-scripts":
                return await this.getModuleRegexScripts(args.id);
            case "risu-set-module-regex-script":
                return await this.setModuleRegexScript(
                    args.id,
                    args.name,
                    args.newName,
                    args.in,
                    args.out,
                    args.type,
                    args.flag,
                    args.ableFlag,
                );
            case "risu-delete-module-regex-script":
                return await this.deleteModuleRegexScript(args.id, args.name);
            case "risu-get-module-lua-script":
                return await this.getModuleLuaScript(args.id);
            case "risu-set-module-lua-script":
                return await this.setModuleLuaScript(args.id, args.code);
        }
        return null;
    }

    async listModules(count: number = 100, offset: number = 0): Promise<RPCToolCallContent[]> {
        if (count > 100) count = 100;
        if (count < 1) count = 1;
        if (offset < 0) offset = 0;

        const modules = this.host.modules().filter((m) => !m.mcp);
        const enabledModules = new Set(this.host.enabledModules());

        const slicedModules = modules.slice(offset, offset + count);

        const result = slicedModules.map((m) => ({
            id: m.id,
            name: m.name,
            description: m.description,
            enabled: enabledModules.has(m.id),
        }));
        for (const row of result) this.host.reads.remember(ownKey(row.id), row);

        return [
            {
                type: "text",
                text: JSON.stringify(result),
            },
        ];
    }

    async getModuleInfo(id: string, fields?: string[]): Promise<RPCToolCallContent[]> {
        const module = this.host.findModule(id);

        if (!module || module.mcp) {
            return moduleNotFound(id);
        }

        const enabledModules = new Set(this.host.enabledModules());
        const defaultFields = ["name", "description", "id", "enabled"];
        const targetFields = fields && fields.length > 0 ? fields : defaultFields;

        const allowedFields = new Set([
            "name",
            "description",
            "id",
            "enabled",
            "lowLevelAccess",
            "backgroundEmbedding",
            "customModuleToggle",
        ]);

        const obj: any = {};
        for (const field of targetFields) {
            if (!allowedFields.has(field)) continue;

            if (field === "enabled") {
                obj.enabled = enabledModules.has(module.id);
            } else {
                // A missing field drops out of the JSON text, but the model saw that it is missing.
                obj[field] = (module as Record<string, unknown>)[field];
            }
        }

        this.host.reads.remember(ownKey(id), obj);
        return [
            {
                type: "text",
                text: JSON.stringify(obj),
            },
        ];
    }

    async setModuleInfo(id: string, data: any): Promise<RPCToolCallContent[]> {
        if (data && typeof data === "object" && Object.hasOwn(data, "lowLevelAccess")) {
            return [
                {
                    type: "text",
                    text: "Error: Field lowLevelAccess cannot be modified via MCP; change it in the module settings UI.",
                },
            ];
        }

        // `data` is unchecked: it is read only once the module was found.
        const given = () => Object.keys(data).filter((key) => Object.hasOwn(infoFieldTypes, key));

        return await this.writeConfirmed(
            id,
            "risu-set-module-info",
            (name) => `modify module (${name}) information${fieldList(given())}`,
            (module) => {
                const patch: Record<string, unknown> = {};
                let enabled: boolean | undefined;
                for (const key of given()) {
                    if (key === "enabled") {
                        enabled = data[key];
                    } else {
                        patch[key] = data[key];
                    }
                }

                // The patch is checked and written before the enabled list changes: a refused value changes nothing.
                const error = this.moduleWriteError(id, patch, enabled);
                if (error) {
                    return error;
                }

                this.host.reads.remember(ownKey(id), data, given());
                const name = typeof patch.name === "string" ? patch.name : module.name;
                return [
                    {
                        type: "text",
                        text: `Successfully updated module ${name || id}`,
                    },
                ];
            },
            (module) => {
                // The tool schema's types, checked before the question and before anything is written.
                for (const key of given()) {
                    if (typeof data[key] !== infoFieldTypes[key]) {
                        return [
                            {
                                type: "text",
                                text: `Error: Field ${key} must be a ${infoFieldTypes[key]}.`,
                            },
                        ];
                    }
                }

                const stored = { ...module, enabled: this.host.enabledModules().includes(id) };
                return this.host.reads.refusal(ownKey(id), stored, given()) ?? 0;
            },
        );
    }

    async listModuleLorebooks(id: string, count: number = 100, offset: number = 0): Promise<RPCToolCallContent[]> {
        const module = this.host.findModule(id);
        if (!module || module.mcp) {
            return moduleNotFound(id);
        }

        if (count > 100) count = 100;
        if (count < 1) count = 1;
        if (offset < 0) offset = 0;

        const lorebook = (module.lorebook || []).slice(offset, offset + count);
        const organized = lorebook.map((entry) => {
            return {
                alwaysActive: entry.alwaysActive,
                keys: entry.key,
                name: lorebookName(entry),
            };
        });
        for (const row of organized) this.host.reads.remember(loreKey(id, row.name), row);

        return [
            {
                type: "text",
                text: JSON.stringify(organized),
            },
        ];
    }

    async getModuleLorebook(id: string, names: string[]): Promise<RPCToolCallContent[]> {
        const module = this.host.findModule(id);
        if (!module || module.mcp) {
            return moduleNotFound(id);
        }

        const entries = (module.lorebook || []).filter((entry) => names.includes(lorebookName(entry)));

        if (entries.length === 0) {
            return [
                {
                    type: "text",
                    text: `Error: Lorebook entries with names "${names.join(", ")}" not found.`,
                },
            ];
        }

        const result = entries.map(lorebookRow);
        for (const row of result) this.host.reads.remember(loreKey(id, row.name), row);

        return [
            {
                type: "text",
                text: JSON.stringify(result),
            },
        ];
    }

    async setModuleLorebook(
        id: string,
        name: string,
        content?: string,
        keys?: string[],
        newName?: string,
        alwaysActive?: boolean,
    ): Promise<RPCToolCallContent[]> {
        const tool = "risu-set-module-lorebook";
        const args = { id, name, content, keys, newName, alwaysActive };
        const given = givenFields(args);
        return await this.writeConfirmed(
            id,
            tool,
            (moduleName) => `add/modify module (${moduleName}) lorebook (${name})${fieldList(given)}`,
            (module, index) => {
                const lorebook = module.lorebook ?? [];

                if (index === -1) {
                    const newEntry = {
                        key: keys?.join(",") || "",
                        bookVersion: 2,
                        content: content || "",
                        comment: newName || name,
                        alwaysActive: alwaysActive || false,
                        secondkey: "",
                        selective: false,
                        insertorder: 100,
                        mode: "normal" as const,
                    };
                    return this.patchModule(
                        id,
                        { lorebook: [...lorebook, newEntry] },
                        `Successfully added lorebook entry "${newName || name}" to module ${module.name}`,
                        () => this.host.reads.remember(loreKey(id, lorebookName(newEntry)), lorebookRow(newEntry)),
                    );
                }

                const entry = { ...lorebook[index] };

                if (content !== undefined) {
                    entry.content = content;
                }
                if (keys !== undefined) {
                    entry.key = keys.join(",");
                }
                if (newName !== undefined) {
                    entry.comment = newName;
                }
                if (alwaysActive !== undefined) {
                    entry.alwaysActive = alwaysActive;
                }

                return this.patchModule(
                    id,
                    { lorebook: lorebook.map((other, i) => (i === index ? entry : other)) },
                    `Successfully updated lorebook entry "${name}" in module ${module.name}`,
                    () =>
                        this.host.reads.remember(
                            loreKey(id, lorebookName(entry)),
                            lorebookRow(entry),
                            [...given, "name"],
                            loreKey(id, name),
                        ),
                );
            },
            (module) =>
                this.argumentError(tool, args) ??
                namedEntryIndex(
                    name,
                    module.lorebook,
                    lorebookName,
                    (entry) => this.host.reads.refusal(loreKey(id, name), lorebookRow(entry), given),
                    () => this.host.reads.missing(loreKey(id, name)),
                ),
        );
    }

    async deleteModuleLorebook(id: string, name: string): Promise<RPCToolCallContent[]> {
        return await this.writeConfirmed(
            id,
            "risu-delete-module-lorebook",
            (moduleName) => `delete module (${moduleName}) lorebook (${name})`,
            (module, index) => {
                const lorebook = module.lorebook ?? [];

                if (index === -1) {
                    return [
                        {
                            type: "text",
                            text: `Error: Lorebook entry with name "${name}" not found.`,
                        },
                    ];
                }

                return this.patchModule(
                    id,
                    { lorebook: lorebook.filter((_, i) => i !== index) },
                    `Successfully deleted lorebook entry "${name}" from module ${module.name}`,
                    () => this.host.reads.forget(loreKey(id, name)),
                );
            },
            (module) =>
                namedEntryIndex(name, module.lorebook, lorebookName, (entry) =>
                    this.host.reads.refusal(loreKey(id, name), lorebookRow(entry)),
                ),
        );
    }

    async getModuleRegexScripts(id: string): Promise<RPCToolCallContent[]> {
        const module = this.host.findModule(id);

        if (!module || module.mcp) {
            return moduleNotFound(id);
        }

        const organized = (module.regex || []).map(scriptRow);
        for (const row of organized) this.host.reads.remember(scriptKey(id, row.comment), row);

        return [
            {
                type: "text",
                text: JSON.stringify(organized),
            },
        ];
    }

    async setModuleRegexScript(
        id: string,
        name: string,
        newName?: string,
        regexIn?: string,
        regexOut?: string,
        type?: string,
        flag?: string,
        ableFlag?: boolean,
    ): Promise<RPCToolCallContent[]> {
        const tool = "risu-set-module-regex-script";
        const args = { id, name, newName, in: regexIn, out: regexOut, type, flag, ableFlag };
        const given = givenFields(args);
        return await this.writeConfirmed(
            id,
            tool,
            (moduleName) => `add/modify module (${moduleName}) regex script (${name})${fieldList(given)}`,
            (module, index) => {
                const regex = module.regex ?? [];

                if (index === -1) {
                    const newScript = {
                        comment: newName || name,
                        in: regexIn || "",
                        out: regexOut || "",
                        type: type || "editdisplay",
                        flag: flag || "",
                        ableFlag: ableFlag !== undefined ? ableFlag : true,
                    };
                    return this.patchModule(
                        id,
                        { regex: [...regex, newScript] },
                        `Successfully added regex script "${newName || name}" to module ${module.name}`,
                        () => this.host.reads.remember(scriptKey(id, scriptName(newScript)), scriptRow(newScript)),
                    );
                }

                const script = { ...regex[index] };

                if (newName !== undefined) script.comment = newName;
                if (regexIn !== undefined) script.in = regexIn;
                if (regexOut !== undefined) script.out = regexOut;
                if (type !== undefined) script.type = type;
                if (flag !== undefined) script.flag = flag;
                if (ableFlag !== undefined) script.ableFlag = ableFlag;

                return this.patchModule(
                    id,
                    { regex: regex.map((other, i) => (i === index ? script : other)) },
                    `Successfully updated regex script "${name}" in module ${module.name}`,
                    () =>
                        this.host.reads.remember(
                            scriptKey(id, scriptName(script)),
                            scriptRow(script),
                            [...given, "comment"],
                            scriptKey(id, name),
                        ),
                );
            },
            (module) =>
                this.argumentError(tool, args) ??
                namedEntryIndex(
                    name,
                    module.regex,
                    scriptName,
                    (script) => this.host.reads.refusal(scriptKey(id, name), scriptRow(script), given),
                    () => this.host.reads.missing(scriptKey(id, name)),
                ),
        );
    }

    async deleteModuleRegexScript(id: string, name: string): Promise<RPCToolCallContent[]> {
        return await this.writeConfirmed(
            id,
            "risu-delete-module-regex-script",
            (moduleName) => `delete module (${moduleName}) regex script (${name})`,
            (module, index) => {
                const regex = module.regex ?? [];

                if (index === -1) {
                    return [
                        {
                            type: "text",
                            text: `Error: Regex script with name "${name}" not found.`,
                        },
                    ];
                }

                return this.patchModule(
                    id,
                    { regex: regex.filter((_, i) => i !== index) },
                    `Successfully deleted regex script "${name}" from module ${module.name}`,
                    () => this.host.reads.forget(scriptKey(id, name)),
                );
            },
            (module) =>
                namedEntryIndex(name, module.regex, scriptName, (script) =>
                    this.host.reads.refusal(scriptKey(id, name), scriptRow(script)),
                ),
        );
    }

    async getModuleLuaScript(id: string): Promise<RPCToolCallContent[]> {
        const module = this.host.findModule(id);
        if (!module || module.mcp) {
            return moduleNotFound(id);
        }

        const lua = luaEffect(module.trigger);
        if (lua) this.host.reads.remember(ownKey(id), { code: lua.code });

        const firstTrigger = module.trigger?.[0];
        if (firstTrigger?.effect?.[0]?.type === "triggerlua" && firstTrigger.effect[0].code.trim().length > 0) {
            return [
                {
                    type: "text",
                    text: firstTrigger.effect[0].code,
                },
            ];
        }

        return [
            {
                type: "text",
                text: "Error: This module does not contain a Lua trigger.",
            },
        ];
    }

    async setModuleLuaScript(id: string, code: string): Promise<RPCToolCallContent[]> {
        const tool = "risu-set-module-lua-script";
        return await this.writeConfirmed(
            id,
            tool,
            (name) => `modify module (${name}) lua script`,
            (module) => {
                const firstTrigger = module.trigger?.[0];
                if (firstTrigger?.effect?.[0]?.type === "triggerlua") {
                    const trigger = {
                        ...firstTrigger,
                        effect: firstTrigger.effect.map((effect, i) => (i === 0 ? { ...effect, code } : effect)),
                    };
                    return this.patchModule(
                        id,
                        { trigger: (module.trigger ?? []).map((other, i) => (i === 0 ? trigger : other)) },
                        `Successfully updated Lua script for module ${module.name}`,
                        () => this.host.reads.remember(ownKey(id), { code }),
                    );
                }

                return [
                    {
                        type: "text",
                        text: "Error: User must first change the trigger type to Lua manually.",
                    },
                ];
            },
            (module) => {
                const lua = luaEffect(module.trigger);
                return (
                    this.argumentError(tool, { id, code }) ??
                    (lua && this.host.reads.refusal(ownKey(id), { code: lua.code })) ??
                    0
                );
            },
        );
    }
}
