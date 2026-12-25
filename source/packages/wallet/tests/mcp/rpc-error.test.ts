import { test } from "node:test";
import assert from "node:assert/strict";

import { rpcNodeError } from "../../src/rpc-error.ts";

// A provider refusing an archive read (the shape a public RPC returns without a token).
const ARCHIVE_403 =
    "failed to get account for 0x7e3d929EbD5bDC84d02Bd3205c777578f33A214D: HTTP error 403 with body: " +
    '{"jsonrpc":"2.0","error":{"code":-32602,"message":"Archive requests require a personal token. Get one at: https://www.allnodes.com/publicnode"},"id":311}';

/** ethers v6 CALL_EXCEPTION from eth_estimateGas, as wrapped by Railgun's sanitizeError. */
function railgunEstimateError(): Error {
    const ethersError = Object.assign(
        new Error(
            'missing revert data (action="estimateGas", data=null, reason=null, transaction={ "data": "0xd5774a28", "from": "0x31dA70eD52B7ae12738638B88AEFAa6894741c8b" }, code=CALL_EXCEPTION)',
        ),
        {
            code: "CALL_EXCEPTION",
            shortMessage: "missing revert data",
            info: {
                error: { code: -32603, message: ARCHIVE_403 },
                payload: {
                    method: "eth_estimateGas",
                    params: [{ from: "0x31da70ed52b7ae12738638b88aefaa6894741c8b", data: "0xd5774a28" }],
                },
            },
        },
    );
    return new Error("RPC connection error.", { cause: ethersError });
}

test("rpcNodeError digs the node's message out of a Railgun-sanitized estimate error", () => {
    const node = rpcNodeError(railgunEstimateError());
    assert.ok(node?.startsWith("failed to get account for 0x7e3d929E"));
    assert.match(node!, /Archive requests require a personal token/);
});

test("rpcNodeError never returns the wrapped transaction payload", () => {
    const node = rpcNodeError(railgunEstimateError())!;
    assert.doesNotMatch(node, /0xd5774a28|estimateGas|0x31dA70eD/i);
});

test("rpcNodeError reads ethers' plain `error` field (non-call requests such as getBalance)", () => {
    const error = Object.assign(new Error("could not coalesce error"), {
        code: "UNKNOWN_ERROR",
        error: { code: -32603, message: ARCHIVE_403 },
    });
    assert.match(rpcNodeError(error)!, /^failed to get account for/);
});

test("rpcNodeError: malformed and unrelated inputs give undefined", () => {
    assert.equal(rpcNodeError(undefined), undefined);
    assert.equal(rpcNodeError(null), undefined);
    assert.equal(rpcNodeError("RPC connection error."), undefined);
    assert.equal(rpcNodeError(new Error("public ETH balance 0 is below 1")), undefined);
    assert.equal(rpcNodeError({ error: { message: "no numeric code" } }), undefined);
    assert.equal(rpcNodeError({ info: { error: { code: -32000, message: "   " } } }), undefined);
});

test("rpcNodeError flattens and caps a long node message", () => {
    const node = rpcNodeError({ error: { code: -32603, message: `line one\n\n${"x".repeat(1_000)}` } })!;
    assert.ok(!node.includes("\n"));
    assert.ok(node.length <= 301, `capped, got ${node.length}`);
    assert.ok(node.endsWith("…"));
});
