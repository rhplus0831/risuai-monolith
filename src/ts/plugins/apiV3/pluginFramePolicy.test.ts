import { expect, it } from "vitest";
import { canNameFileServer, codeServerPolicy, fileServerPolicy } from "./pluginFramePolicy";

/** The policy as a map of its rules to their sources. */
const rules = (servers: string[]) =>
    Object.fromEntries(
        fileServerPolicy(servers)
            .split("; ")
            .map((rule) => rule.split(" "))
            .map(([name, ...sources]) => [name, sources]),
    );
const own = [`${location.origin}/api/asset/`, `${location.origin}/sw/img/`];

it("lets a plugin's window load the app's own files, and nothing from a server nobody allowed", () => {
    const policy = rules([]);
    expect(policy["img-src"]).toEqual(["data:", "blob:", ...own]);
    expect(policy["media-src"]).toEqual(["data:", "blob:", ...own]);
    // The font servers the app allows in messages too.
    expect(policy["font-src"].slice(0, 4)).toEqual(["data:", "blob:", ...own]);
    expect(policy["font-src"].slice(4)).toContain("https://fonts.gstatic.com");
    expect(policy["style-src"][0]).toBe("'unsafe-inline'");
    expect(policy["style-src"].slice(1)).toEqual(policy["font-src"].slice(4));
    expect(Object.values(policy).flat()).not.toContain("*");
});

it("names an allowed server on any port in every rule", () => {
    for (const sources of Object.values(rules(["cdn.example.com", "10.0.0.2"]))) {
        expect(sources).toEqual(expect.arrayContaining(["http://cdn.example.com:*", "http://10.0.0.2:*"]));
    }
});

it("lets code come from the plugin itself and from allowed servers, and knows no nonce", () => {
    const own = "script-src 'unsafe-inline' 'wasm-unsafe-eval' blob: data:";
    expect(codeServerPolicy([])).toBe(own);
    expect(codeServerPolicy(["cdn.example.com", "10.0.0.2"])).toBe(`${own} http://cdn.example.com:* http://10.0.0.2:*`);
});

it("names no server that a policy cannot hold", () => {
    for (const host of ["cdn.example.com", "localhost", "xn--9t4b11yi5a.com", "10.0.0.2"]) {
        expect(canNameFileServer(host), host).toBe(true);
    }
    for (const host of ["", "::1", "2001:db8::1", "*", "*.example.com", "a b", "a.com; img-src *", "a/b", "a..b"]) {
        expect(canNameFileServer(host), host).toBe(false);
    }
});
