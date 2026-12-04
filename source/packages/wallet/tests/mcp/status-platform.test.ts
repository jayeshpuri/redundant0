import assert from "node:assert/strict";
import { test } from "node:test";
import { walletStatusSourceSupported } from "../../src/bridge.ts";
import { startTuiStatus } from "../../src/mcp/tui-status.ts";

test("unsupported platforms safely disable only optional status publication", () => {
    assert.equal(walletStatusSourceSupported("linux"), true);
    for (const platform of ["darwin", "win32"] as const) {
        assert.equal(walletStatusSourceSupported(platform), false);
        const stop = startTuiStatus(platform);
        assert.doesNotThrow(stop);
        assert.doesNotThrow(stop);
    }
});
