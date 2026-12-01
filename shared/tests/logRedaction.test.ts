import { expect, it } from "vitest";
import { redactHeaderText, redactUrlCredentials } from "../logRedaction.ts";

it("masks the MCP session header while preserving other header values", () => {
    const headers = { "Mcp-Session-Id": "active-session", "Content-Type": "application/json" };
    expect(JSON.parse(redactHeaderText(JSON.stringify(headers)))).toEqual({
        ...headers,
        "Mcp-Session-Id": "[redacted]",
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
