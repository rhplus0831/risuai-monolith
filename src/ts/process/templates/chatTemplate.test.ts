import { expect, it, vi } from "vitest";
import { applyChatTemplate, chatTemplates } from "./chatTemplate";

const loadJinja = vi.hoisted(() => vi.fn());
vi.mock("@huggingface/jinja", async (importOriginal) => {
    loadJinja();
    return importOriginal<typeof import("@huggingface/jinja")>();
});

it("loads Jinja on the first render and applies messages, names and generation markers", async () => {
    expect(Object.keys(chatTemplates)).not.toHaveLength(0);
    expect(loadJinja).not.toHaveBeenCalled();

    const result = await applyChatTemplate(
        [
            { role: "system", content: "Speak plainly." },
            { role: "user", content: "Hello" },
            { role: "assistant", content: "Welcome" },
        ],
        {
            type: "jinja",
            profile: null,
            custom:
                "{{ risu_char }} / {{ risu_user }}\n" +
                "{% for message in messages %}{{ message.role }}: {{ message.content }}\n{% endfor %}" +
                "{% if add_generation_prompt %}assistant: {% endif %}",
            characterName: "Mira",
            userName: "Sam",
        },
    );
    expect(result).toBe("Mira / Sam\nsystem: Speak plainly.\nuser: Hello\nassistant: Welcome\nassistant: ");
    expect(loadJinja).toHaveBeenCalledTimes(1);
});
