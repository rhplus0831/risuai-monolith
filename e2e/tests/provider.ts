import { once } from "node:events";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";

/** The spec owns the replies and any gates holding a stream open. */
export async function startProvider(listener: RequestListener) {
    const server = createServer(listener);
    await once(server.listen(0, "127.0.0.1"), "listening");
    const { port } = server.address() as AddressInfo;
    let closing: Promise<void> | undefined;
    return {
        origin: `http://127.0.0.1:${port}`,
        // Between cases the next test still needs the same port.
        closeAllConnections: () => server.closeAllConnections(),
        close(mode: "graceful" | "force" = "graceful") {
            return (closing ??= new Promise<void>((resolve, reject) => {
                // Stop accepting connections before dropping any still-held streams.
                server.close((error) => (error ? reject(error) : resolve()));
                if (mode === "force") server.closeAllConnections();
            }));
        },
    };
}

export type LoopbackProvider = Awaited<ReturnType<typeof startProvider>>;
