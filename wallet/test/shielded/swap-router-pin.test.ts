import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { RailgunBackend } from "../../src/shielded/wallet/railgun.ts";

// A fake JSON-RPC node: has code at every address (so the Railgun contract
// check passes) and reports the client version we choose.
function fakeNode(clientVersion: string): Promise<{ server: Server; url: string }> {
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        const request = JSON.parse(body) as { id: number; method: string } | Array<{ id: number; method: string }>;
        const answer = (r: { id: number; method: string }) => ({
          jsonrpc: "2.0",
          id: r.id,
          result: r.method === "web3_clientVersion" ? clientVersion : r.method === "eth_chainId" ? "0xaa36a7" : "0x60",
        });
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(Array.isArray(request) ? request.map(answer) : answer(request)));
      });
    });
    server.listen(0, "127.0.0.1", () => {
      const address = server.address() as { port: number };
      resolve({ server, url: `http://127.0.0.1:${address.port}` });
    });
  });
}

const dir = mkdtempSync(join(tmpdir(), "swap-router-pin-"));
after(() => rmSync(dir, { recursive: true, force: true }));

function backend(url: string, swapRouter: string) {
  return new RailgunBackend({
    dir,
    chainId: 11155111,
    rpcUrls: [url],
    simRpc: "",
    poiNodes: [],
    poiMode: "off",
    broadcastMode: "public_wallet",
    debug: false,
    swapRouter,
  });
}

test("the demo swap-router override is refused unless every chain RPC is Anvil", async () => {
  const geth = await fakeNode("Geth/v1.14.0");
  try {
    await assert.rejects(
      backend(geth.url, "0x90AC099B8BB2417606812044d02BbbcEB4C76f1a").start(),
      /Refusing WALLET_SIGNER_SWAP_ROUTER: chain RPC .* is not Anvil \("Geth\/v1\.14\.0"\)/,
    );
  } finally {
    geth.server.close();
  }
});

test("a malformed swap-router override is refused before anything else", async () => {
  const anvil = await fakeNode("anvil/v1.0.0");
  try {
    await assert.rejects(backend(anvil.url, "0xnot-an-address").start(), /WALLET_SIGNER_SWAP_ROUTER is not an address/);
  } finally {
    anvil.server.close();
  }
});
