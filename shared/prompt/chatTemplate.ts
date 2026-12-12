import { Template } from "@huggingface/jinja";
import type { OpenAIChat } from "../openai.ts";
import { chatTemplates, templateEffect } from "./chatTemplateMetadata.ts";

export { chatTemplates, templateEffect, type TemplateEffect } from "./chatTemplateMetadata.ts";

/**
 * Shared synchronous instruct rendering with Hugging Face Jinja. Callers supply the template
 * choice and name callbacks; this module copies role/content before applying template effects.
 * Only user, assistant, and system roles reach rendering. Template errors propagate and rendering
 * has no time limit, so hosts must choose the execution boundary for untrusted templates.
 */

/** Template selection, custom Jinja source, and late-read character and user names. */
export type ChatTemplateInput = {
    /** A `chatTemplates` key, or `jinja` for `jinjaTemplate`. */
    type: string;
    jinjaTemplate: string;
    /** `risu_char` and `risu_user`, read when the template renders. */
    characterName: () => string;
    userName: () => string;
};

/**
 * Renders `messages` with a Hugging Face Jinja template (`@huggingface/jinja`): `chatTemplates[type]`,
 * or `input.jinjaTemplate` for `jinja`. Only `user`, `assistant`, and `system` messages are passed.
 * `alter_user_assistant_roles` folds same-role runs into alternating turns starting with a user.
 * Leading system messages keep their own block unless `no_system_messages` is set. Other system
 * messages join the user side with a `System: ` label, keeping notes in order. The template sees
 * `add_generation_prompt` true and empty `bos_token` and `eos_token`, and both names are read on every
 * render. Rendering is synchronous with no work or time limit, so a template that loops long blocks
 * its caller; a template error or `raise_exception` throws.
 */
export function renderChatTemplate(messages: OpenAIChat[], input: ChatTemplateInput): string {
    const type = input.type;
    const template =
        type === "jinja"
            ? new Template(input.jinjaTemplate)
            : new Template(chatTemplates[type as keyof typeof chatTemplates]);
    const formattedMessages: {
        role: "user" | "assistant" | "system";
        content: string;
    }[] = [];

    const effects = templateEffect[type] ?? [];
    const noSystemMessages = effects.includes("no_system_messages");
    const alterUserAssistantRoles = effects.includes("alter_user_assistant_roles");
    for (let { role, content } of messages) {
        if (role !== "user" && role !== "assistant" && role !== "system") continue;

        const previous = formattedMessages.at(-1);
        const atStart = !previous || previous.role === "system";
        if (role === "system" && (noSystemMessages || (alterUserAssistantRoles && !atStart))) {
            role = "user";
            content = "System: " + content;
        }
        if (alterUserAssistantRoles) {
            if (previous?.role === role) {
                previous.content += "\n" + content;
                continue;
            }
            if (role === "assistant" && atStart) {
                formattedMessages.push({ role: "user", content: "" });
            }
        }
        formattedMessages.push({ role, content });
    }
    // Llama2 emits the system block inside its first user turn.
    if (alterUserAssistantRoles && formattedMessages.at(-1)?.role === "system") {
        formattedMessages.push({ role: "user", content: "" });
    }

    return template.render({
        messages: formattedMessages,
        add_generation_prompt: true,
        risu_char: input.characterName(),
        risu_user: input.userName(),
        eos_token: "",
        bos_token: "",
    });
}
