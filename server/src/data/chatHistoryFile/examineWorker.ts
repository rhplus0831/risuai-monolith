import { parentPort, workerData } from "node:worker_threads";
import { createChatHistoryStore } from "../chatHistoryStore.ts";
import type { ChatHistoryExamineReply, ChatHistoryExamineRequest } from "./examineRunner.ts";

// The shared store opens resources read-only and uses the same capture transaction as beforeLoss.
// Examine mode skips schema initialization and the startup recount on this secondary connection.
let now = 0;
const history = createChatHistoryStore({
    ...(workerData as { file: string; databaseFile: string }),
    mode: "examine",
    now: () => now,
});
parentPort!.on("message", (request: ChatHistoryExamineRequest) => {
    now = request.now;
    const writes = history.writeCount();
    const result = history.examine(request.characterId, request.chatId, "timed");
    parentPort!.postMessage({
        id: request.id,
        result,
        changed: history.writeCount() !== writes,
    } satisfies ChatHistoryExamineReply);
});
