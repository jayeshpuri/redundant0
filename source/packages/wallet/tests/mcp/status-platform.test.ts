import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { walletStatusSourceSupported } from "../../src/bridge.ts";
import { currentTuiStatusSource, startTuiStatus } from "../../src/mcp/tui-status.ts";
import { statusSource } from "../../src/status-source.ts";
import walletStatusFooter from "../../status-footer.ts";

test("the read-only status endpoint starts on every platform; only the attested announcement is Linux-only", async () => {
    assert.equal(walletStatusSourceSupported("linux"), true);
    for (const platform of ["darwin", "win32"] as const) {
        assert.equal(walletStatusSourceSupported(platform), false);
        const stop = startTuiStatus(platform);
        // The extension's private stdio channel reads the source on platforms
        // where the /proc-attested bridge announcement cannot run.
        try {
            const source = await currentTuiStatusSource();
            assert.ok(source, `${platform}: the private channel can read the live source`);
            assert.ok(Number.isInteger(source.port) && source.port > 0 && source.port <= 65_535);
            assert.match(source.token, /^[a-f0-9]{64}$/);
            const bare = await fetch(`http://127.0.0.1:${source.port}/status`);
            assert.equal(bare.status, 401);
            const authed = await fetch(`http://127.0.0.1:${source.port}/status`, {
                headers: { authorization: `Bearer ${source.token}` },
            });
            assert.equal(authed.status, 200);
        } finally {
            stop();
        }
        assert.equal(currentTuiStatusSource(), undefined, "stopping withdraws the source");
        assert.doesNotThrow(stop, "stopping twice stays safe");
    }
});

test("the footer retains a private source received before the TUI starts and clears it on shutdown", () => {
    const handlers = new Map<string, (event: unknown, ctx: unknown) => void>();
    const register = walletStatusFooter({
        on: (name: string, handler: (event: unknown, ctx: unknown) => void) => handlers.set(name, handler),
    } as unknown as ExtensionAPI);
    const source = { port: 1, token: "a".repeat(64) };
    try {
        register(source);
        handlers.get("session_start")!({}, { hasUI: true, ui: { setFooter() {} } });
        assert.equal(statusSource(), source);
    } finally {
        handlers.get("session_shutdown")!({}, {});
    }
    assert.equal(statusSource(), undefined);
});
