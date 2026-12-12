import net from "node:net";
import path from "node:path";

/**
 * Environment parsing for the listener in server/src/main.ts and startup options in server/src/app.ts.
 * The authentication bypass checks the resolved listener address, including the `--local-only`
 * default. For a nonzero asset clock offset, `createServerContext` checks `RISU_HOST` directly.
 * Both checks require a numeric loopback address. Invalid flags, password digests, or clock
 * offsets throw before startup can proceed.
 */

/**
 * `main.ts` listens on `PORT` (default 6001) and `RISU_HOST` (default all interfaces).
 * `localOnly` (`--local-only`, passed by `pnpm run server:local-only`) accepts a numeric loopback
 * `RISU_HOST` and defaults to `127.0.0.1` when the variable is blank or unset.
 * `RISU_SAVE_DIR` replaces `cwd/save`. Relative paths resolve against the supplied root.
 * `RISU_AGENT_DEV_AUTH_BYPASS=TRUE` (or `1`, any case) lets every protected route through without
 * a login on a loopback listener (`pnpm dev:agent`, `util/agentDev.mjs`). A nonblank flag value
 * other than true, false, `1`, or `0` throws with the variable's name and stops startup.
 * `parsePasswordSeed` validates `RISU_PASSWORD_SHA256` for `createServerContext`, which uses the
 * digest to seed only a missing file.
 */
export type ListenConfig = {
    port: number;
    hostname: string | undefined;
    savePath: string;
    authBypass: boolean;
};

/** The address `localOnly` listens on when `RISU_HOST` names none. */
export const LOCAL_ONLY_HOST = "127.0.0.1";
export const EMPTY_STRING_SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

/** Resolves port, host, save directory, and the loopback-restricted authentication bypass. */
export function readListenConfig(
    env: NodeJS.ProcessEnv,
    rootDir: string,
    options: { localOnly?: boolean } = {},
): ListenConfig {
    let hostname = env.RISU_HOST?.trim() || undefined;
    if (options.localOnly) {
        if (hostname && !isLoopbackHost(hostname)) {
            throw new Error(
                `--local-only listens only on a loopback address, but RISU_HOST is ${hostname}; unset RISU_HOST or set it to 127.0.0.1`,
            );
        }
        hostname ??= LOCAL_ONLY_HOST;
    }
    const authBypass = parseFlag(env.RISU_AGENT_DEV_AUTH_BYPASS, "RISU_AGENT_DEV_AUTH_BYPASS");
    if (authBypass && !(hostname && isLoopbackHost(hostname))) {
        throw new Error(
            `RISU_AGENT_DEV_AUTH_BYPASS needs RISU_HOST set to a numeric loopback address such as 127.0.0.1 (got ${hostname ?? "unset, every interface"})`,
        );
    }
    const saveDir = env.RISU_SAVE_DIR?.trim();
    return {
        port: Number(env.PORT || 6001),
        hostname,
        savePath: saveDir ? path.resolve(rootDir, saveDir) : path.join(rootDir, "save"),
        authBypass,
    };
}

/**
 * `RISU_PASSWORD_SHA256`, trimmed: unset or blank is no seed. A seed must be 64 hex digits and
 * differ from the empty password's digest. Answers the digest in lowercase.
 */
export function parsePasswordSeed(raw: string | undefined): string | undefined {
    const value = raw?.trim().toLowerCase();
    if (!value) {
        return undefined;
    }
    if (!/^[0-9a-f]{64}$/.test(value)) {
        throw new Error(
            "Invalid RISU_PASSWORD_SHA256: expected the 64-character SHA-256 hex of the password, as printf '%s' '<password>' | sha256sum prints it",
        );
    }
    if (value === EMPTY_STRING_SHA256) {
        throw new Error("Invalid RISU_PASSWORD_SHA256: the password must not be empty");
    }
    return value;
}

/**
 * A numeric loopback address: `127.0.0.0/8` or `::1` (without brackets). A name such as `localhost`,
 * or a bracketed `[::1]`, is refused: Node hands either to the resolver (`/etc/hosts`, NSS), which
 * could map it to another interface.
 */
export function isLoopbackHost(host: string): boolean {
    if (net.isIPv4(host)) {
        return host.split(".")[0] === "127";
    }
    return net.isIPv6(host) && new net.SocketAddress({ address: host, family: "ipv6" }).address === "::1";
}

function parseFlag(raw: string | undefined, name: string): boolean {
    const value = raw?.trim().toLowerCase();
    if (!value || value === "false" || value === "0") {
        return false;
    }
    if (value === "true" || value === "1") {
        return true;
    }
    throw new Error(`Invalid ${name}: ${raw} (expected TRUE or FALSE)`);
}

/** A nonzero development offset for both lifecycle clocks requires an explicit numeric loopback `RISU_HOST`. */
export function parseAssetClockOffset(raw: string | undefined, host: string | undefined): number {
    const value = raw?.trim();
    if (!value) {
        return 0;
    }
    const offset = Number(value);
    if (!/^[+-]?\d+$/.test(value) || !Number.isSafeInteger(offset)) {
        throw new Error(`Invalid RISU_AGENT_DEV_ASSET_CLOCK_OFFSET_MS: ${raw}`);
    }
    if (offset !== 0 && !isLoopbackHost(host?.trim() ?? "")) {
        throw new Error("RISU_AGENT_DEV_ASSET_CLOCK_OFFSET_MS needs RISU_HOST set to a numeric loopback address");
    }
    return offset;
}
