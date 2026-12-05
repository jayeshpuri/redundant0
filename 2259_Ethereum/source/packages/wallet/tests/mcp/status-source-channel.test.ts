/**
 * The private status-source channel (packages/wallet/src/status-source-channel.ts):
 * the wallet server advertises the capability and hands its read-only loopback
 * endpoint to the extension's client over stdio — the pipe is the attestation,
 * so the balance footer works on every platform. Offline: a fake chain stands
 * in for Sepolia; the account need not be funded for the handshake.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { STATUS_SOURCE_METHOD, requestStatusSource } from "../../src/status-source-channel.ts";
import { SEPOLIA, startFundedChain } from "./helpers/fake-chain.ts";
import { TEST_KEY_0, connect } from "./helpers/harness.ts";

const dirs: string[] = [];
after(() => {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

test("the wallet server hands its read-only status endpoint to the extension client", async () => {
    const chain = await startFundedChain();
    const dir = mkdtempSync(join(tmpdir(), "pi-status-source-"));
    dirs.push(dir);
    const client = await connect({
        WALLET_DIR: dir,
        WALLET_PRIVATE_KEY: TEST_KEY_0,
        EVM_RPC_URL: chain.url,
        EVM_CHAIN_ID: String(SEPOLIA),
        WALLET_DEFER_RPC: "1",
        WALLET_TOR: "0",
        WALLET_SIGNER_ENABLED: "0",
    });
    try {
        assert.ok(client.getServerCapabilities()?.experimental?.[STATUS_SOURCE_METHOD], "capability advertised");
        const reply = await requestStatusSource(client);
        assert.ok(reply, "the server answered the private request");
        assert.ok("port" in reply, "the live endpoint is returned, not unavailable");
        assert.ok(reply.port > 0 && reply.port <= 65_535);
        assert.match(reply.token, /^[a-f0-9]{64}$/);
        // The endpoint itself stays token-gated on loopback.
        const bare = await fetch(`http://127.0.0.1:${reply.port}/status`);
        assert.equal(bare.status, 401);
        const authed = await fetch(`http://127.0.0.1:${reply.port}/status`, {
            headers: { authorization: `Bearer ${reply.token}` },
        });
        assert.equal(authed.status, 200);
        const snapshot = (await authed.json()) as { account: unknown; public: unknown[] };
        assert.ok(Array.isArray(snapshot.public), "a real snapshot, not an error page");
    } finally {
        await client.close();
        await chain.close();
    }
});
