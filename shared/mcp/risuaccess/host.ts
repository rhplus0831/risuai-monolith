import type { character, groupChat, Message } from "../../database.ts";
import type { RPCToolCallContent, ToolDescriptor } from "../../llm/request.ts";
import type { RisuModule } from "../../modules.ts";
import type { DeepReadonly } from "../../readonly.ts";
import type { ReadMemory } from "./reads.ts";

/** An MCP tool as a client lists it (`inputSchema` is a JSON schema). */
export type MCPTool = {
    name: string;
    description: string;
    inputSchema: any;
    annotations?: any;
};

/** One group of tools of an internal MCP: its schemas, and a call (null when the name is not its own). */
export abstract class MCPToolHandler {
    abstract getTools(): MCPTool[];
    abstract handle(toolName: string, args: any): Promise<RPCToolCallContent[] | null>;

    /**
     * The refusal of arguments that do not fit the tool's own schema, or null when they do. Nothing before a handler
     * checks them, and a null sent for a text would be stored in the text's place. A missing `id` is left to the
     * lookup, where it means the current character.
     */
    protected argumentError(toolName: string, args: Record<string, unknown>): RPCToolCallContent[] | null {
        const { properties, required } = this.getTools().find((tool) => tool.name === toolName)!.inputSchema;
        for (const [name, { type, enum: choices }] of Object.entries<{ type: string; enum?: unknown[] }>(properties)) {
            const value = args[name];
            const optional = !required.includes(name);
            if (value === undefined && (optional || name === "id")) continue;

            const list = type === "array";
            const fits = list
                ? Array.isArray(value) && value.every((item) => typeof item === "string")
                : typeof value === type && (!choices || choices.includes(value));
            if (fits) continue;

            const expected = list ? "an array of strings" : choices ? `one of ${choices.join(", ")}` : `a ${type}`;
            return [
                {
                    type: "text",
                    text: `Error: Argument ${name} must be ${expected}${optional ? ", or left out" : ""}.`,
                },
            ];
        }
        return null;
    }
}

/** The outcome of a host write: done, no such record, or a refused value (nothing was changed). */
export type RisuAccessWrite = { ok: true } | { ok: false; notFound: true } | { ok: false; error: string };

/**
 * A character as the tools read it: its own fields. Its chats are not part of it (the tab's records
 * hold none; `currentMessages` reads the current chat).
 */
export type RisuAccessCharacter = Omit<character, "chats" | "chatPage"> | Omit<groupChat, "chats" | "chatPage">;

/**
 * What the RisuAccess tools (`internal:risuai`) need from where they run: the tab's mirror and
 * mutation modules (`src/ts/process/mcp/risuaccess/`), or the server's store inside a job
 * (`server/src/mcp/internal.ts`). The handlers hold no data of their own.
 *
 * Reads return the records as they are now, typed read-only. A write is synchronous and built from
 * the record the handler just read (the mutation rule: consent, the record found again by its id,
 * then the write with no await in between); a failure that is not the write's own (the job's end)
 * throws.
 */
export type RisuAccessHost = {
    /**
     * The character a tool names: by `chaId`, else by name; the current one for an empty id. One in the Trash is not
     * found, and a name that several active characters share throws (`onlyCharacterNamed`).
     */
    getCharacter(id: string): DeepReadonly<RisuAccessCharacter> | undefined;
    /** The character with `chaId`, as it is now. */
    findCharacter(chaId: string): DeepReadonly<RisuAccessCharacter> | undefined;
    characters(): readonly DeepReadonly<RisuAccessCharacter>[];
    /** An oldest-first page of the current chat, offset from the newest message. Omit count for all messages. */
    currentMessages(
        char: DeepReadonly<Omit<character, "chats" | "chatPage">>,
        count?: number,
        offset?: number,
    ): Promise<readonly DeepReadonly<Message>[]>;
    /** Sets own fields of a character (`updateCharacter`'s rules: the fixed fields are refused). */
    updateCharacter(chaId: string, patch: Record<string, unknown>): RisuAccessWrite;
    modules(): readonly DeepReadonly<RisuModule>[];
    enabledModules(): readonly string[];
    findModule(id: string): DeepReadonly<RisuModule> | undefined;
    /**
     * Sets fields of a module (`updateModule`) and, when `enabled` is given, enables or disables it
     * globally after the fields were accepted: both or neither.
     */
    updateModule(id: string, patch: Record<string, unknown>, enabled?: boolean): RisuAccessWrite;
    /** What the model of the chat this host serves last read; it outlives the host, which is built per call or job. */
    reads: ReadMemory;
    /** Asks the user whether `tool` may do `action`. */
    confirm(tool: string, action: string): Promise<boolean>;
};

export type { RPCToolCallContent, ToolDescriptor };
