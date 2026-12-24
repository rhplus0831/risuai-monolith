/** The retired command consumes the rest of its pipeline, including any legacy pipe separators. */
export function isRetiredMultisend(segment: string): boolean {
    return /^\s*\/?multisend(?=[\s|]|$)/.test(segment);
}

/** English `/?` Markdown for the tab's language catalog and the job's alert notice. */
export function englishSlashCommandHelp(source: "composer" | "trigger") {
    const textRule = source === "composer" ? "\n- The rest of the line is text, including `|`." : "";
    return `# /input [text]
- Ask for text and return the answer.
- \`/input Hello World\`
# /echo [text]
- Show an alert and leave the pipe unchanged. The pipe starts empty.
- \`/echo Hello World\`
# /popup [text]
- Show an alert and leave the pipe unchanged. The pipe starts empty.
- \`/popup Hello World\`
# /pass [text]
- Pass the text to the next command.
- \`/pass Hello World\`
# /buttons labels=[array]
- Show buttons from a JSON array. Return the selected button's zero-based index as text.
- \`/buttons labels=["Yes","No"]\` returns \`0\` for Yes or \`1\` for No.
# /speak [text]
- Speak the text aloud.
- \`/speak Hello World\`
# /send [text]
- Add a user message to the chat.${textRule}
- \`/send Hello World\`
# /sendas [text]
- Add a character message to the chat.${textRule}
- \`/sendas Hello World\`
# /comment [text]
- Add a comment to the last message.${textRule}
- \`/comment Hello World\`
# /cut [index]
- Delete one message by index, starting at 0.
- \`/cut 1\` deletes the second message.
# /del [N]
- Keep only the last N messages and delete all earlier messages without confirmation.
- When N is negative or larger than the number of messages, nothing is deleted.
- \`/del 1\` keeps only the newest message. \`/del 0\` deletes all messages.
# /len [array]
- Return the length of a JSON array.
- \`/len ["Hello","World"]\` returns \`2\`.
# /setvar key=[key] [value]
- Set a variable.
- \`/setvar key=hello world\`
# /addvar key=[key] [value]
- Add a value to a variable.
- \`/addvar key=damage 10\`
# /getvar key=[key]
- Return a variable's value.
- \`/getvar key=damage\`
# /test_lorebook
- Show prompts for active lorebook entries and return the result as JSON.
# /trigger [name]
- Run the named trigger, skipping blank names. The next command receives an empty pipe.
# /?
- Show this help.`;
}
