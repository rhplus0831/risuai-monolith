// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
    isLocalNetworkHost,
    isLocalNetworkUrl,
    isRestrictedNetworkHost,
    isRestrictedNetworkUrl,
} from "../localNetwork.ts";

describe("isRestrictedNetworkHost", () => {
    it("blocks loopback, private, CGNAT, link-local, metadata, internal names, and IPv4 shorthand forms", () => {
        for (const host of [
            "",
            "   ",
            "localhost",
            "localhost.",
            "sub.localhost",
            "foo.local",
            "metadata.google.internal",
            "service.internal",
            "ollama",
            "0.0.0.0",
            "0.1.2.3",
            "10.0.0.1",
            "100.64.0.1",
            "100.127.255.254",
            "127.0.0.1",
            "127.0.0.2",
            "127.1",
            "2130706433",
            "0177.0.0.1",
            "169.254.169.254",
            "172.16.0.1",
            "172.31.255.254",
            "192.168.1.1",
            "224.0.0.1",
            "255.255.255.255",
            "::",
            "[::]",
            "::1",
            "[::1]",
            "[fe80::1%eth0]",
            "fc00::1",
            "fd12:3456:789a::1",
            "fe80::1",
            "::ffff:127.0.0.1",
            "[::ffff:127.0.0.1]",
            "::ffff:7f00:1",
            "::ffff:169.254.169.254",
            "::ffff:a9fe:a9fe",
            "::ffff:10.0.0.1",
            "64:ff9b::127.0.0.1",
            "not::valid::ipv6",
        ]) {
            expect(isRestrictedNetworkHost(host), host).toBe(true);
        }
    });

    it("blocks special-use IPv4 ranges and their IPv6 embeddings", () => {
        for (const host of [
            "192.0.0.255",
            "192.0.2.1",
            "192.88.99.1",
            "198.18.0.1",
            "198.19.255.255",
            "198.51.100.1",
            "203.0.113.1",
            "::ffff:192.0.2.1",
            "64:ff9b::198.18.0.1",
            "2002:7f00:0001::",
            "2002:c000:0201::",
        ]) {
            expect(isRestrictedNetworkHost(host), host).toBe(true);
        }
    });

    it("blocks special-use IPv6 prefixes including IPv4-compatible addresses", () => {
        for (const host of [
            "::8.8.8.8",
            "::808:808",
            "64:ff9b:1::a9fe:a9fe",
            "64:ff9b:1::808:808",
            "100::1",
            "2001::1",
            "2001:1ff:ffff::1",
            "2001:db8::1",
            "3fff::1",
            "3fff:fff::1",
            "5f00::1",
            "2620:4f:8000::1",
        ]) {
            expect(isRestrictedNetworkHost(host), host).toBe(true);
        }
    });

    it("permits public domains, public IPv4/IPv6 addresses, and IPv4-mapped public IPv6 addresses", () => {
        for (const host of [
            "api.openai.com",
            "example.org.",
            "8.8.8.8",
            "1.1.1.1",
            "93.184.216.34",
            "100.63.255.254",
            "100.128.0.1",
            "172.32.0.1",
            "192.0.1.1",
            "192.88.100.1",
            "198.20.0.1",
            "2001:200::1",
            "2001:4860:4860::8888",
            "2002:0808:0808::",
            "3fff:1000::1",
            "64:ff9b::808:808",
            "::ffff:93.184.216.34",
            "::ffff:0808:0808",
        ]) {
            expect(isRestrictedNetworkHost(host), host).toBe(false);
        }
    });

    it("keeps restricted ranges separate from local-network routing", () => {
        for (const host of ["127.0.0.2", "192.0.2.1", "198.18.0.1", "2002:7f00:1::", "64:ff9b:1::808:808"]) {
            expect(isLocalNetworkHost(host), host).toBe(false);
        }
        expect(isLocalNetworkHost("127.0.0.1")).toBe(true);
    });
});

describe("isRestrictedNetworkUrl", () => {
    it("blocks non-HTTP(S) protocols, malformed URLs, and restricted hosts", () => {
        for (const url of [
            "",
            "not-a-url",
            "/relative/path",
            "file:///etc/passwd",
            "ftp://example.com/file",
            "javascript:alert(1)",
            "http://127.0.0.2:8080/api",
            "https://foo.localhost/hook",
            "http://169.254.169.254/latest/meta-data/",
            "http://metadata.google.internal/",
            "http://[::ffff:127.0.0.1]/",
        ]) {
            expect(isRestrictedNetworkUrl(url), url).toBe(true);
        }
    });

    it("permits public HTTP and HTTPS URLs", () => {
        expect(isRestrictedNetworkUrl("https://api.example.com/v1/chat")).toBe(false);
        expect(isRestrictedNetworkUrl("http://93.184.216.34:8080/status")).toBe(false);
    });
});

describe("isLocalNetworkHost", () => {
    it("accepts localhost, loopback, private, link-local, local IPv6, and .local/unqualified hosts", () => {
        for (const host of [
            "localhost",
            "127.0.0.1",
            "0.0.0.0",
            "::1",
            "10.1.2.3",
            "172.16.0.1",
            "172.31.255.254",
            "192.168.10.20",
            "169.254.12.34",
            "fc00::1",
            "fd12:3456:789a::1",
            "fe80::1234",
            "model-server.local",
            "litellm",
            // A trailing dot names the DNS root and does not change the host.
            "localhost.",
            "LOCALHOST.",
            "ollama.local.",
        ]) {
            expect(isLocalNetworkHost(host), host).toBe(true);
        }
    });

    it("rejects public hosts", () => {
        for (const host of ["8.8.8.8", "1.1.1.1", "api.openai.com", "api.openai.com.", "2001:4860:4860::8888"]) {
            expect(isLocalNetworkHost(host), host).toBe(false);
        }
    });
});

describe("isLocalNetworkUrl", () => {
    it("accepts local URLs and rejects public or invalid URLs", () => {
        for (const url of [
            "http://192.168.0.10:11435/v1",
            "http://localhost:8080",
            "http://[fd00::1]:4000/v1",
            "http://my-box.local/v1/chat/completions",
            "http://litellm:4000/v1/chat/completions",
            "http://localhost./v1",
            "http://ollama.local./v1",
        ]) {
            expect(isLocalNetworkUrl(url), url).toBe(true);
        }
        for (const url of [
            "https://api.openai.com/v1/chat/completions",
            "https://api.openai.com./v1",
            "https://example.com",
            "",
            "not-a-url",
        ]) {
            expect(isLocalNetworkUrl(url), url).toBe(false);
        }
    });
});
