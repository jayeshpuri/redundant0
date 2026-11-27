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

import { approvalPayload, requestApproval, type ApprovalRequest } from "../../src/mcp/approval.ts";
// @ts-expect-error plain .mjs child script without type declarations
import { valid as ttyValid } from "../../src/mcp/tty-approval.mjs";

const TTY_SCRIPT = new URL("../../src/mcp/tty-approval.mjs", import.meta.url).pathname;

function modernRequest(overrides: Partial<ApprovalRequest> = {}): ApprovalRequest {
  return {
    approvalMode: "tty",
    kind: "transfer_erc20",
    amount: "20",
    tokenSymbol: "USDC",
    tokenAddress: "0x" + "cd".repeat(20),
    requestedAt: Date.now(),
    recipient: "0x" + "ab".repeat(20),
    contactName: "Alice",
    chainId: 11155111,
    networkName: "Local Anvil",
    feeEth: "0.01",
    feeSymbol: "ETH",
    payloadHash: "0x" + "11".repeat(32),
    policyReasons: ["above_auto_approve"],
    warnings: [],
    timeoutMs: 5_000,
    ...overrides,
  };
}

test("tty approval accepts the wire format approval.ts actually sends", () => {
  assert.equal(ttyValid(JSON.parse(approvalPayload(modernRequest()))), true);
  assert.equal(
    ttyValid(JSON.parse(approvalPayload(modernRequest({
      kind: "agent_action", amount: "0", actionTitle: "Sign a message", actionLines: ["Message:", "hello"],
    })))),
    true,
  );
  // Malformed: a transfer may not carry agent lines, and the chain must be CAIP-2.
  assert.equal(ttyValid({ ...JSON.parse(approvalPayload(modernRequest())), actionLines: ["x"] }), false);
  assert.equal(ttyValid({ ...JSON.parse(approvalPayload(modernRequest())), chain: "sepolia" }), false);
});

// End to end through a real pseudo-terminal (util-linux `script`): the child
// reads the request on stdin and the answer from /dev/tty.
const hasScript = spawnSync("script", ["--version"], { encoding: "utf8" }).stdout?.includes("util-linux") ?? false;

function runTty(request: ApprovalRequest, answer: string) {
  const dir = mkdtempSync(join(tmpdir(), "pi-tty-"));
  try {
    const file = join(dir, "request.json");
    writeFileSync(file, approvalPayload(request));
    const command = `${JSON.stringify(process.execPath)} ${JSON.stringify(TTY_SCRIPT)} < ${JSON.stringify(file)}`;
    return spawnSync("script", ["-qec", command, "/dev/null"], { input: `${answer}\n`, encoding: "utf8", timeout: 15_000 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("tty approval prompts for a valid request and returns the typed decision", { skip: !hasScript && "needs util-linux script" }, () => {
  const yes = runTty(modernRequest(), "y");
  assert.equal(yes.status, 0, yes.stderr);
  assert.match(yes.stdout, /Pi wallet approval \(terminal\)/);
  assert.match(yes.stdout, /Approval code: 0x1111/);
  assert.match(yes.stdout, /\{"allowed":true\}/);

  const no = runTty(modernRequest({ kind: "agent_action", amount: "0", actionTitle: "Sign a message", actionLines: ["Message:", "hello"] }), "n");
  assert.equal(no.status, 0, no.stderr);
  assert.match(no.stdout, /Sign a message/);
  assert.match(no.stdout, /\{"allowed":false\}/);
});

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
