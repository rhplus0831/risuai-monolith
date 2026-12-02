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
 * A type's `templateEffect` list applies its effects first, each on its own: `no_system_messages`
 * turns system messages into `System: ` user messages, and `alter_user_assistant_roles` folds
 * same-role runs into alternating turns that start with the user. The template sees
 * `add_generation_prompt` true and empty `bos_token` and `eos_token`, and both names are read on every
 * render. Rendering is synchronous with no work or time limit, so a template that loops long blocks
 * its caller; a template error or `raise_exception` throws.
 */
export function renderChatTemplate(messages: OpenAIChat[], input: ChatTemplateInput): string {
    const type = input.type;
    // Only `role` and `content` are read, and the effects rewrite them, so those are the copy.
    let clonedMessages = messages.map((message) => ({ role: message.role, content: message.content }));
    const template =
        type === "jinja"
            ? new Template(input.jinjaTemplate)
            : new Template(chatTemplates[type as keyof typeof chatTemplates]);
    let formatedMessages: {
        role: "user" | "assistant" | "system";
        content: string;
    }[] = [];

    const effects = templateEffect[type] ?? [];
    const noSystemMessages = effects.includes("no_system_messages");
    const alterUserAssistantRoles = effects.includes("alter_user_assistant_roles");
    for (let i = 0; i < clonedMessages.length; i++) {
        const message = clonedMessages[i];
        if (message.role !== "user" && message.role !== "assistant" && message.role !== "system") {
            continue;
        }
        if (noSystemMessages && message.role === "system") {
            message.role = "user";
            message.content = "System: " + message.content;
        }
        if (alterUserAssistantRoles) {
            if (message.role === "user") {
                if (formatedMessages.length % 2 === 0) {
                    formatedMessages.push({
                        role: "user",
                        content: message.content,
                    });
                } else {
                    formatedMessages[formatedMessages.length - 1].content += "\n" + message.content;
                }
            } else {
                if (formatedMessages.length % 2 === 1 || formatedMessages.length === 0) {
                    if (formatedMessages.length === 0) {
                        formatedMessages.push({
                            role: "user",
                            content: "",
                        });
                    }
                    formatedMessages.push({
                        role: "assistant",
                        content: message.content,
                    });
                } else {
                    formatedMessages[formatedMessages.length - 1].content += "\n" + message.content;
                }
            }
        } else {
            formatedMessages.push({
                role: message.role,
                content: message.content,
            });
        }
    }

    return template.render({
        messages: formatedMessages,
        add_generation_prompt: true,
        risu_char: input.characterName(),
        risu_user: input.userName(),
        eos_token: "",
        bos_token: "",
    });
}
