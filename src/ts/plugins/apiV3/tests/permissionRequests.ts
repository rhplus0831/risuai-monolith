import { onTestFinished } from "vitest";
import { deferred, type FakeResourceServer } from "../../../storage/tests/fakeResourceServer";

type Transport = Pick<FakeResourceServer, "fetch">;

/** Hold the first matching write before dispatch or an already captured read response before delivery. */
export function holdPermissionRequest(server: { current: Transport | null }, fake: Transport, method: "PUT" | "GET") {
    const entered = deferred();
    const released = deferred();
    const statuses: number[] = [];
    let held = false;
    server.current = {
        async fetch(path, init) {
            if (path !== "/api/resources/pluginPermissions/main" || (init?.method ?? "GET") !== method) {
                return fake.fetch(path, init);
            }
            let snapshot: Response | undefined;
            if (!held) {
                held = true;
                if (method === "GET") snapshot = await fake.fetch(path, init);
                entered.resolve();
                await released.promise;
            }
            const response = snapshot ?? (await fake.fetch(path, init));
            statuses.push(response.status);
            return response;
        },
    };
    return {
        statuses,
        release: released.resolve,
        /** `work`: the call the request belongs to; left out when the request is made beside its call. */
        async entered(work?: Promise<unknown>) {
            // A failed assertion must not strand the shared permission queue behind a held request.
            onTestFinished(async () => {
                released.resolve();
                await Promise.allSettled(work ? [work] : []);
            });
            await Promise.race(work ? [entered.promise, work] : [entered.promise]);
            if (!held) throw new Error(`Permission work finished before the expected ${method}`);
        },
    };
}
