import type { ServerHolder } from "./chatStoreHarness";
import { createServerAuthMockForFetch } from "./serverAuthMock";

/** Resolve the server and its fetch method on each call so a new boot or a test's spy takes effect. */
export function createChatStoreAuthMock(server: ServerHolder) {
    return createServerAuthMockForFetch((path, init) => server.current!.fetch(path, init));
}
