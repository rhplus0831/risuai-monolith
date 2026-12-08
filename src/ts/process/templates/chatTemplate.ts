import { effectiveCharacter } from "../../storage/characterVersions.svelte";
import { activeMainProfile } from "../../storage/settingsViews.svelte";
import type { ModelProfile } from "../../../../shared/database.ts";
import { presetFieldValue } from "../../../../shared/presets.ts";
import type { OpenAIChat } from "../index.svelte";
import { getUserName } from "src/ts/util";
export { chatTemplates, templateEffect } from "../../../../shared/prompt/chatTemplateMetadata.ts";

type TemplateRenderer = typeof import("../../../../shared/prompt/chatTemplate.ts").renderChatTemplate;
let renderTemplate: TemplateRenderer | undefined;
let rendererImport: Promise<TemplateRenderer> | undefined;

function loadRenderer() {
    return (rendererImport ??= import("../../../../shared/prompt/chatTemplate.ts").then(
        ({ renderChatTemplate }) => (renderTemplate = renderChatTemplate),
        (error: unknown) => {
            rendererImport = undefined;
            throw error;
        },
    ));
}

/**
 * Tab adapter for `shared/prompt/chatTemplate.ts`, re-exporting its built-in templates and effects.
 * Explicit request profile and names override the active main profile and selected names; null
 * profile uses preset defaults. Missing template selection throws, and shared Jinja errors propagate.
 * The first render loads Jinja. Server rendering uses its own adapter in `server/src/llm/chatTemplate.ts`.
 */

/**
 * `renderChatTemplate` (`shared/prompt/chatTemplate.ts`) with the tab's settings: `type` defaults to
 * `instructChatTemplate` and `custom` to `JinjaTemplate`, read from `arg.profile` when one is passed
 * (null: the defaults) and else from the active main profile (`activeMainProfile`). The names default
 * to the selected chat's character's (`effectiveCharacter`: the card that chat uses) and the user's
 * (`getUserName`); throws when no template type is set, and when no character is selected and
 * `characterName` is not passed. The server's counterpart is `server/src/llm/chatTemplate.ts`.
 */
export const applyChatTemplate = (
    messages: OpenAIChat[],
    arg: {
        type?: string;
        custom?: string;
        /** A captured request profile; null uses defaults instead of the active profile. */
        profile?: ModelProfile | null;
        /** The request's chat's character and persona names; default: the selected ones. */
        characterName?: string;
        userName?: string;
    } = {},
): string | Promise<string> => {
    const currentChar = effectiveCharacter();
    const field = (name: "instructChatTemplate" | "JinjaTemplate") =>
        arg.profile === undefined
            ? activeMainProfile[name]
            : (presetFieldValue(arg.profile ?? undefined, name) as string);
    const type = arg.type ?? field("instructChatTemplate");
    if (!type) {
        throw new Error("Template type is not set");
    }
    const input = {
        type,
        jinjaTemplate: arg.custom ?? field("JinjaTemplate"),
        characterName: () => arg.characterName ?? currentChar.name,
        userName: () => arg.userName ?? getUserName(),
    };
    return renderTemplate ? renderTemplate(messages, input) : loadRenderer().then((render) => render(messages, input));
};
