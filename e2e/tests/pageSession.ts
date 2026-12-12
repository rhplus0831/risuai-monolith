import { openApp } from "../../util/playwright/stack.mjs";
import { expect, type Page, type Request } from "../fixtures";

export interface PageSession {
    page: Page;
    errors: string[];
    api: (path: string, init?: { method?: string; body?: string }) => Promise<{ status: number; body: any }>;
    /** Wait for a fresh request on each open. Call settle separately when the seed needs idle saves. */
    open: () => Promise<void>;
    /** Resource reads can return a newer epoch than the page has seen. */
    setEpoch: (epoch: string | undefined) => void;
}

/** Each page tracks its own requests, including when two tabs share a context. */
export function pageSession(page: Page, baseURL: string, observeRequest?: (request: Request) => void): PageSession {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(String(error).slice(0, 300)));
    let auth: string | null = null;
    let epoch: string | null = null;
    page.on("request", (request) => {
        const headers = request.headers();
        if (headers["risu-auth"]) auth = headers["risu-auth"];
        if (headers["x-resource-epoch"]) epoch = headers["x-resource-epoch"];
        observeRequest?.(request);
    });
    page.on("response", (response) => {
        const value = response.headers()["x-resource-epoch"];
        if (value) epoch = value;
    });
    const open = async () => {
        auth = null;
        await openApp(page, baseURL);
        for (let i = 0; i < 40 && !auth; i++) {
            await page.waitForTimeout(250);
        }
        expect(auth, "the app sent an authenticated request").toBeTruthy();
    };
    const api = async (path: string, init: { method?: string; body?: string } = {}) => {
        const response = await fetch(baseURL + path, {
            ...init,
            headers: { "risu-auth": auth!, "x-resource-epoch": epoch!, "content-type": "application/json" },
        });
        return { status: response.status, body: await response.json().catch(() => null) };
    };
    const setEpoch = (value: string | undefined) => {
        if (value) epoch = value;
    };
    return { page, errors, api, open, setEpoch };
}
