// The request context evaluates CBS in the job or through a callback to the requesting tab.
import type { RequestContext } from "./context.ts";
import { messages } from "./messages.ts";
import { jsonOutputTrimmer } from "./util.ts";

type SchemaContext = Pick<RequestContext, "db" | "parseCbs">;

export async function convertInterfaceToSchema(int: string, ctx: SchemaContext) {
    if (!int.startsWith("interface ") && !int.startsWith("export interface ")) {
        // The request fails with this text, so it names the setting: a bare `JSON.parse` message
        // ("Unexpected end of JSON input" for an empty schema) reads as a broken prompt or answer.
        if (int.trim() === "") {
            throw new Error(messages.errors.jsonSchemaEmpty);
        }
        try {
            return JSON.parse(int);
        } catch (error) {
            throw new Error(messages.errors.jsonSchemaInvalid(error instanceof Error ? error.message : String(error)));
        }
    }

    int = await ctx.parseCbs(int);

    type SchemaProp = {
        type: "array" | "string" | "number" | "boolean";
        items?: SchemaProp;
        enum?: string[];
        const?: string;
    };

    const lines = int.split("\n");
    let schema = {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        additionalProperties: false,
        properties: {} as { [key: string]: SchemaProp },
        required: [] as string[],
    };
    for (let i = 1; i < lines.length; i++) {
        let content = lines[i].trim();
        if (content === "{") {
            continue;
        }
        if (content === "}") {
            continue;
        }
        if (content === "") {
            continue;
        }

        let placeHolders: string[] = [];

        content = content
            .replace(/\\"/gu, "\uE9b4a")
            .replace(/\\'/gu, "\uE9b4b")
            .replace(/"(.+?)"/gu, function (match, p1) {
                placeHolders.push(match);
                return `\uE9b4d${placeHolders.length - 1}`;
            })
            .replace(/'(.+?)'/gu, function (match, p1) {
                placeHolders.push(`"${p1}"`);
                return `\uE9b4d${placeHolders.length - 1}`;
            })

            .split("//")[0]
            .trim() //remove comments

            .replace(/((number)|(string)|(boolean))\[\]/gu, "Array<$1>");

        if (content.endsWith(",") || content.endsWith(";")) {
            content = content.slice(0, -1);
        }

        let spData = content.replace(/ /g, "").split(":");

        if (spData.length !== 2) {
            throw "SyntaxError Found";
        }

        const [property, typeData] = spData;
        if (property.trimEnd().endsWith("?")) {
            throw new Error(messages.errors.jsonSchemaOptionalProperty);
        }

        switch (typeData) {
            case "string":
            case "number":
            case "boolean": {
                schema.properties[property] = {
                    type: typeData,
                };
                break;
            }
            case "Array<string>":
            case "Array<number>":
            case "Array<boolean>": {
                const ogType = typeData.slice(6, -1);

                schema.properties[property] = {
                    type: "array",
                    items: {
                        type: ogType as "string" | "number" | "boolean",
                    },
                };
                break;
            }
            default: {
                const types = typeData.split("|");
                const strings: string[] = [];
                for (const t of types) {
                    if (!t.startsWith("\uE9b4d")) {
                        throw "Unsupported Type Detected";
                    }
                    const textIndex = t.replace("\uE9b4d", "");
                    const text = placeHolders[parseInt(textIndex)];
                    const textParsed = JSON.parse(text.replace(/\uE9b4a/gu, '\\"').replace(/\uE9b4b/gu, "'"));
                    strings.push(textParsed);
                }
                if (strings.length === 1) {
                    schema.properties[property] = {
                        type: "string",
                        const: strings[0],
                    };
                } else {
                    schema.properties[property] = {
                        type: "string",
                        enum: strings,
                    };
                }
            }
        }

        schema.required.push(property);
    }
    return schema;
}

export async function getOpenAIJSONSchema(ctx: SchemaContext, schema?: string) {
    const db = ctx.db;
    return {
        name: "format",
        strict: db.strictJsonSchema,
        schema: await convertInterfaceToSchema(schema ?? db.jsonSchema, ctx),
    };
}

export async function getGeneralJSONSchema(ctx: SchemaContext, schema?: string, excludes: string[] = []) {
    const db = ctx.db;

    function process(data: any) {
        // `null` is a legal schema value (`default`, `const`, `examples`), and a whole schema can be `true`.
        if (data === null || typeof data !== "object") return data;
        const keys = Object.keys(data);
        for (const key of keys) {
            if (excludes.includes(key)) {
                delete data[key];
            }
            if (typeof data[key] === "object") {
                data[key] = process(data[key]);
            }
        }
        return data;
    }

    const d = await convertInterfaceToSchema(schema ?? db.jsonSchema, ctx);
    return process(d);
}

/** Keep incomplete snapshots and non-JSON answers intact. A selected value always becomes reply text. */
export async function extractJSON(data: string, format: string, ctx: SchemaContext): Promise<string> {
    if (typeof data !== "string") return "";
    const text = data.trim();
    const json = jsonOutputTrimmer(text);
    if (!json.startsWith("{") && !json.startsWith("[")) return text;
    try {
        let value: unknown = JSON.parse(json);
        const path = await ctx.parseCbs(format);
        for (const key of path.split(".")) {
            if (value === null || typeof value !== "object" || !Object.hasOwn(value, key)) return "";
            value = (value as Record<string, unknown>)[key];
        }
        if (value === null) return "";
        return typeof value === "object" ? JSON.stringify(value) : String(value);
    } catch {
        return text;
    }
}
