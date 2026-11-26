import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import walletApprovalBridge, { detailsFor } from "../../approval-bridge.ts";

test("approval details emit the canonical verification value", () => {
  const details = detailsFor({
    approvalMode: "auto",
    kind: "transfer_eth",
    amount: "1",
    tokenSymbol: "ETH",
    requestedAt: Date.now(),
    recipient: "0x" + "ab".repeat(20),
    contactName: "Alice",
    verification: "user_confirmed",
    chainId: 31337,
    networkName: "Local Anvil",
    feeEth: "0.001",
    feeSymbol: "ETH",
    payloadHash: "0x" + "11".repeat(32),
    policyReasons: [],
    warnings: [],
    timeoutMs: 1000,
  });
  assert.match(details, /^Verification: user_confirmed$/m);
});

test("Pi approval bridge creates a token file and answers the modal prompt", async () => {
  const temp = mkdtempSync(join(tmpdir(), "pi-bridge-"));
  const file = join(temp, "approval.json");
  const previous = process.env.WALLET_APPROVAL_BRIDGE;
  process.env.WALLET_APPROVAL_BRIDGE = file;

  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  let prompts = 0;
  const ctx = {
    mode: "tui",
    hasUI: true,
    ui: {
      custom: async () => {
        prompts += 1;
        return true;
      },
      notify: () => {},
    },
  };
  const pi = {
    on(name: string, handler: (...args: unknown[]) => unknown) {
      handlers.set(name, handler);
    },
  };
  walletApprovalBridge(pi as never);

  try {
    await handlers.get("session_start")!({}, ctx);
    assert.equal(existsSync(file), true);
    assert.equal(statSync(file).mode & 0o777, 0o600);

    const bridge = JSON.parse(readFileSync(file, "utf8")) as {
      url: string;
      token: string;
    };
    const response = await fetch(`${bridge.url}/approve`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${bridge.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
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
      }),
    });
    const result = (await response.json()) as { allowed: boolean };
    assert.equal(result.allowed, true);
    assert.equal(prompts, 1);

    await handlers.get("session_shutdown")!();
    assert.equal(existsSync(file), false);
  } finally {
    await handlers.get("session_shutdown")?.();
    if (previous === undefined) delete process.env.WALLET_APPROVAL_BRIDGE;
    else process.env.WALLET_APPROVAL_BRIDGE = previous;
    rmSync(temp, { recursive: true, force: true });
  }
});
