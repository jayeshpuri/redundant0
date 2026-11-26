import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { JsonRpcProvider } from "ethers";

import { forkStaleness, isStaleForkError, rpcNodeError, STALE_FORK_HINT } from "../../src/rpc-error.ts";

// Shapes captured from a stale Anvil fork of Sepolia (upstream publicnode).
const ARCHIVE_403 =
  'failed to get account for 0x7e3d929EbD5bDC84d02Bd3205c777578f33A214D: HTTP error 403 with body: ' +
  '{"jsonrpc":"2.0","error":{"code":-32602,"message":"Archive requests require a personal token. Get one at: https://www.allnodes.com/publicnode"},"id":311}';

/** ethers v6 CALL_EXCEPTION from eth_estimateGas, as wrapped by Railgun's sanitizeError. */
function railgunEstimateError(): Error {
  const ethersError = Object.assign(
    new Error('missing revert data (action="estimateGas", data=null, reason=null, transaction={ "data": "0xd5774a28", "from": "0x31dA70eD52B7ae12738638B88AEFAa6894741c8b" }, code=CALL_EXCEPTION)'),
    {
      code: "CALL_EXCEPTION",
      shortMessage: "missing revert data",
      info: {
        error: { code: -32603, message: ARCHIVE_403 },
        payload: { method: "eth_estimateGas", params: [{ from: "0x31da70ed52b7ae12738638b88aefaa6894741c8b", data: "0xd5774a28" }] },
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
  const error = Object.assign(new Error("could not coalesce error"), { code: "UNKNOWN_ERROR", error: { code: -32603, message: ARCHIVE_403 } });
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

test("isStaleForkError recognises the fork's upstream failures and nothing else", () => {
  assert.equal(isStaleForkError(ARCHIVE_403), true);
  assert.equal(isStaleForkError("Archive requests require a personal token."), true);
  assert.equal(isStaleForkError("failed to get account for 0xabc: error sending request"), true);
  assert.equal(isStaleForkError("RPC connection error."), false);
  assert.equal(isStaleForkError("execution reverted: Invalid Snark Proof"), false);
});

/** A minimal JSON-RPC server: eth_chainId answers, eth_getBalance answers `balance` or fails with `balanceError`. */
async function withRpc(
  answer: { balanceError?: { code: number; message: string } },
  run: (provider: JsonRpcProvider) => Promise<void>,
): Promise<void> {
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const parsed = JSON.parse(body) as { id: number; method: string } | Array<{ id: number; method: string }>;
    const one = (call: { id: number; method: string }) =>
      call.method === "eth_getBalance" && answer.balanceError
        ? { jsonrpc: "2.0", id: call.id, error: answer.balanceError }
        : { jsonrpc: "2.0", id: call.id, result: call.method === "eth_chainId" ? "0xaa36a7" : "0x0" };
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(Array.isArray(parsed) ? parsed.map(one) : one(parsed)));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const provider = new JsonRpcProvider(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, 11155111, { staticNetwork: true });
  try {
    await run(provider);
  } finally {
    provider.destroy();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

test("forkStaleness: a fork whose upstream refuses archive reads is reported stale, with the fix", async () => {
  await withRpc({ balanceError: { code: -32603, message: ARCHIVE_403 } }, async (provider) => {
    const stale = await forkStaleness(provider);
    assert.ok(stale?.startsWith("stale fork: failed to get account for"));
    assert.ok(stale!.includes(STALE_FORK_HINT));
  });
});

test("forkStaleness: a healthy RPC (zero balance for a random address) is not stale", async () => {
  await withRpc({}, async (provider) => {
    assert.equal(await forkStaleness(provider), undefined);
  });
});

test("forkStaleness: an unrelated RPC error is not reported as staleness", async () => {
  await withRpc({ balanceError: { code: -32000, message: "header not found" } }, async (provider) => {
    assert.equal(await forkStaleness(provider), undefined);
  });
});

test("forkStaleness probes a different random address each time", async () => {
  const seen: string[] = [];
  const provider = { getBalance: async (address: string) => { seen.push(address); return 0n; } };
  await forkStaleness(provider);
  await forkStaleness(provider);
  assert.equal(seen.length, 2);
  assert.notEqual(seen[0], seen[1]);
  for (const address of seen) assert.match(address, /^0x[0-9a-f]{40}$/);
});
