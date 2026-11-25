import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

test("tty approval rejects a malformed request before prompting", () => {
  const result = spawnSync(
    process.execPath,
    [new URL("../../src/mcp/tty-approval.mjs", import.meta.url).pathname],
    { input: "{}", encoding: "utf8", timeout: 10_000 },
  );
  assert.equal(result.status, 2);
  assert.match(result.stderr, /Invalid approval request/);
});

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { requestApproval, type ApprovalRequest } from "../../src/mcp/approval.ts";

test("approval goes to Pi's bridge and returns the modal decision", async () => {
  const temp = mkdtempSync(join(tmpdir(), "pi-approval-"));
  const token = "bridge-token";
  let seen = false;
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      seen = req.headers.authorization === `Bearer ${token}` && body.includes("Alice");
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ allowed: true }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const file = join(temp, "approval.json");
  writeFileSync(file, JSON.stringify({ url: `http://127.0.0.1:${port}`, token }), {
    mode: 0o600,
  });

  const previous = process.env.WALLET_APPROVAL_BRIDGE;
  process.env.WALLET_APPROVAL_BRIDGE = file;
  try {
    const request: ApprovalRequest = {
      approvalMode: "auto",
      kind: "transfer_erc20",
      amount: "20",
      tokenSymbol: "USDC",
      requestedAt: Date.now(),
      recipient: "0x" + "ab".repeat(20),
      contactName: "Alice",
      verification: "user_confirmed",
      chainId: 11155111,
      networkName: "Local Anvil",
      feeEth: "0.01",
      feeSymbol: "ETH",
      payloadHash: "0x" + "11".repeat(32),
      policyReasons: ["above_auto_approve"],
      warnings: [],
      timeoutMs: 5_000,
    };
    const result = await requestApproval(request);
    assert.equal(result.allowed, true);
    assert.equal(result.reason, "approved");
    assert.equal(seen, true);
  } finally {
    if (previous === undefined) delete process.env.WALLET_APPROVAL_BRIDGE;
    else process.env.WALLET_APPROVAL_BRIDGE = previous;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(temp, { recursive: true, force: true });
  }
});
