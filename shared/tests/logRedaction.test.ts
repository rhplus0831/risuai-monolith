import { afterEach, describe, expect, it, vi } from "vitest";
import { redactBodyText, redactHeaderText, redactUrlCredentials } from "../logRedaction.ts";

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

it("masks the MCP session and server sign-in headers while preserving other header values", () => {
    const headers = {
        "Mcp-Session-Id": "active-session",
        "Risu-Auth": "fake-sign-in",
        "Content-Type": "application/json",
    };
    expect(JSON.parse(redactHeaderText(JSON.stringify(headers)))).toEqual({
        ...headers,
        "Mcp-Session-Id": "[redacted]",
        "Risu-Auth": "[redacted]",
    });
});

it("masks credentials in embedded URLs while preserving other query values and fragments", () => {
    expect(
        redactUrlCredentials(
            'Fetch "https://alice:password@example.test/v1?access_token=token&%73ession_ID=session&signature=sig&mode=chat#result"',
        ),
    ).toBe(
        'Fetch "https://example.test/v1?access_token=[redacted]&%73ession_ID=[redacted]&signature=[redacted]&mode=chat#result"',
    );
});

it("masks API key, sign-in and ticket query values in any letter case", () => {
    for (const name of ["api-key", "x-api-key", "x-goog-api-key", "risu-auth", "ticket", "X-Goog-Api-Key", "TICKET"]) {
        expect(redactUrlCredentials(`https://example.test/v1?alt=sse&${name}=fake-value&tickets=2#top`), name).toBe(
            `https://example.test/v1?alt=sse&${name}=[redacted]&tickets=2#top`,
        );
    }
});

describe("redactBodyText", () => {
    const formFields = (body: string) => [...new URLSearchParams(body)];

    it("masks OAuth fields in JSON, double-encoded JSON, and forms, and keeps other values", () => {
        const fields = {
            access_token: "fake-access",
            refresh_token: "fake-refresh",
            client_secret: "fake-secret",
            id_token: "fake-id",
            code_verifier: "fake-verifier",
            token: "fake-token",
        };
        const masked = Object.fromEntries(Object.keys(fields).map((name) => [name, "[redacted]"]));
        const body = JSON.stringify({ ...fields, scope: "read" });
        const expected = { ...masked, scope: "read" };

        expect(JSON.parse(redactBodyText(body))).toEqual(expected);
        expect(JSON.parse(JSON.parse(redactBodyText(JSON.stringify(body))))).toEqual(expected);
        expect(JSON.parse(JSON.parse(redactBodyText(JSON.stringify({ result: body }))).result)).toEqual(expected);
        expect(formFields(redactBodyText(new URLSearchParams({ ...fields, scope: "read" }).toString()))).toEqual(
            Object.entries(expected),
        );
    });

    it("masks code only for an authorization code grant, in JSON and in a form held by a JSON string", () => {
        const grant = { grant_type: "authorization_code", code: "fake-code" };
        const other = { grant_type: "refresh_token", code: "E42" };
        const body = JSON.stringify({
            grant,
            other,
            grantForm: new URLSearchParams(grant).toString(),
            otherForm: new URLSearchParams(other).toString(),
        });

        const result = JSON.parse(redactBodyText(body));
        expect(result.grant).toEqual({ ...grant, code: "[redacted]" });
        expect(result.other).toEqual(other);
        expect(formFields(result.grantForm)).toEqual(Object.entries({ ...grant, code: "[redacted]" }));
        expect(result.otherForm).toBe("grant_type=refresh_token&code=E42");
    });

    it("masks text that starts like JSON but does not parse as a form", () => {
        expect(redactBodyText("{state=1&token=fake-token&mode=chat")).toBe("{state=1&token=%5Bredacted%5D&mode=chat");
    });

    it("does not parse plain string leaves as JSON, because each failed parse is slow", () => {
        const leaves = ["A plain sentence.", "42", "mode=chat&lang=en"];
        const body = JSON.stringify({ messages: leaves, token: "fake-token" });
        const parse = vi.spyOn(JSON, "parse");

        const redacted = redactBodyText(body);
        const parsedTexts = parse.mock.calls.map(([text]) => text);
        parse.mockRestore();

        expect(JSON.parse(redacted)).toEqual({ messages: leaves, token: "[redacted]" });
        expect(parsedTexts).toContain(body);
        expect(parsedTexts.filter((text) => leaves.includes(text))).toEqual([]);
    });

    it.each([
        ["authorization_code", "[redacted]"],
        ["refresh_token", "fake-code"],
    ])("looks up the %s grant type at most once for a form with many code fields", (grantType, code) => {
        const body = `code=fake-code&code=fake-code&code=fake-code&grant_type=${grantType}`;
        let formParses = 0;
        class CountingSearchParams extends URLSearchParams {
            constructor(init?: ConstructorParameters<typeof URLSearchParams>[0]) {
                super(init);
                if (init === body) {
                    formParses++;
                }
            }
        }
        vi.stubGlobal("URLSearchParams", CountingSearchParams);

        const redacted = redactBodyText(body);
        vi.unstubAllGlobals();

        expect(formFields(redacted)).toEqual([
            ["code", code],
            ["code", code],
            ["code", code],
            ["grant_type", grantType],
        ]);
        expect(formParses).toBeLessThanOrEqual(1);
    });
});
