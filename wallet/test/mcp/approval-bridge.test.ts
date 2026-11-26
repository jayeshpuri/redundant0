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

interface Bridge {
  file: string;
  prompts: () => number;
  post: (body: unknown) => Promise<Response>;
  handlers: Map<string, (...args: unknown[]) => unknown>;
}

async function withBridge(run: (bridge: Bridge) => Promise<void>): Promise<void> {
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
    const info = JSON.parse(readFileSync(file, "utf8")) as { url: string; token: string };
    await run({
      file,
      handlers,
      prompts: () => prompts,
      post: (body) =>
        fetch(`${info.url}/approve`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${info.token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
        }),
    });
  } finally {
    await handlers.get("session_shutdown")?.();
    if (previous === undefined) delete process.env.WALLET_APPROVAL_BRIDGE;
    else process.env.WALLET_APPROVAL_BRIDGE = previous;
    rmSync(temp, { recursive: true, force: true });
  }
}

function transferRequest(overrides: Record<string, unknown> = {}) {
  return {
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
    ...overrides,
  };
}

test("Pi approval bridge creates a token file and answers the modal prompt", async () => {
  await withBridge(async ({ file, handlers, post, prompts }) => {
    assert.equal(existsSync(file), true);
    assert.equal(statSync(file).mode & 0o777, 0o600);

    const response = await post(transferRequest());
    const result = (await response.json()) as { allowed: boolean };
    assert.equal(result.allowed, true);
    assert.equal(prompts(), 1);

    await handlers.get("session_shutdown")!();
    assert.equal(existsSync(file), false);
  });
});

test("Pi approval bridge prompts for a shield to a full-length 0zk address", async () => {
  await withBridge(async ({ post, prompts }) => {
    // Real Railgun addresses are 127 characters; a 120 cap declined every shield silently.
    const zk = "0zk1" + "q".repeat(123);
    const response = await post(
      transferRequest({
        amount: "100",
        recipient: zk,
        contactName: "your shielded address",
        recipientSource: "wallet",
        verification: "unverified",
        chainId: 31337,
        networkName: "Railgun chain 31337",
        payloadHash: "ab".repeat(32),
        policyReasons: ["above_auto_approve", "unverified_recipient", "public_onchain_data"],
        warnings: [
          "Private swap on 0x" + "12".repeat(20) + ": receive at least 123456.123456789012345678 WETH " +
            "(expected 124000.123456789012345678 WETH, slippage 0.5%), reshielded to your 0zk.",
        ],
      }),
    );
    assert.equal(response.status, 200);
    assert.equal(((await response.json()) as { allowed: boolean }).allowed, true);
    assert.equal(prompts(), 1);
  });
});

test("Pi approval bridge rejects an oversized recipient without prompting", async () => {
  await withBridge(async ({ post, prompts }) => {
    const response = await post(transferRequest({ recipient: "0zk1" + "q".repeat(300) }));
    assert.equal(response.status, 400);
    assert.equal(prompts(), 0);
  });
});

test("bridge validation accepts the shielded requests the wallet sends (0zk recipients, swap warnings)", async () => {
  const { validApprovalRequest } = await import("../../approval-bridge.ts");
  const zk = "0zk1" + "q".repeat(123); // real Railgun addresses are ~127 chars
  const base = {
    approvalMode: "auto", kind: "transfer_erc20", amount: "100", tokenSymbol: "USDC", requestedAt: Date.now(),
    recipient: zk, contactName: "your shielded address", recipientSource: "wallet", verification: "user_confirmed",
    chainId: 31337, networkName: "Railgun chain 31337", feeEth: "0.00036", feeSymbol: "ETH",
    simulation: "simulated after the exact approval on an Anvil RPC; on other RPCs only the approval is simulated",
    payloadHash: "a".repeat(64), policyReasons: ["above_auto_approve", "unverified_recipient", "public_onchain_data"],
    warnings: [], timeoutMs: 120_000,
  };
  assert.equal(validApprovalRequest(base), true, "shield to own 0zk");
  assert.equal(validApprovalRequest({
    ...base,
    warnings: [
      "Self-signed: your public 0x pays gas and is linked to this private send.",
      `Private swap on Uniswap V2 0xeE567Fe1712Faf6149d80dA1E6934E354124CfE3: receive at least 0.0123 WETH (expected 0.0124 WETH, slippage 0.5%), reshielded to your 0zk.`,
      "Railgun's 0.25% unshield and shield fees apply; the output is reshielded to your 0zk.",
    ],
  }), true, "private swap");
  assert.equal(validApprovalRequest({ ...base, recipient: "0zk1" + "q".repeat(300) }), false, "absurd recipient still refused");
});

test("Pi approval bridge queues a back-to-back prompt instead of rejecting it", async () => {
  await withBridge(async ({ post, prompts }) => {
    // "send 20 USDC to Alice" then "shield 100 USDC": the user answers the first
    // prompt at once; the second must still be shown, at least 3 s later.
    const started = Date.now();
    const first = await post(transferRequest());
    assert.equal(first.status, 200);
    const second = await post(transferRequest({ amount: "100", payloadHash: "0x" + "22".repeat(32) }));
    assert.equal(second.status, 200);
    assert.equal(((await second.json()) as { allowed: boolean }).allowed, true);
    assert.equal(prompts(), 2);
    assert.ok(Date.now() - started >= 2_900, "prompts stay at least 3 s apart");
  });
});

test("Pi approval bridge still refuses a sixth prompt within a minute", async () => {
  await withBridge(async ({ post, prompts }) => {
    const requests = Array.from({ length: 6 }, (_, i) =>
      post(transferRequest({ payloadHash: "0x" + String(i).repeat(64) })),
    );
    // Prompts still queued when the bridge shuts down fail their fetch; that is expected.
    for (const request of requests) request.catch(() => undefined);
    // The sixth is refused at once; the first five are queued 3 s apart, so
    // only wait for the refusal and the first prompt.
    const sixth = await requests[5];
    assert.equal(sixth.status, 429);
    assert.equal((await requests[0]).status, 200);
    // Let the queued five finish (3 s apart) before the bridge shuts down, so no
    // request is still in flight after the test ends.
    const settled = await Promise.allSettled(requests.slice(0, 5).map((request) => request.then((response) => response.status)));
    assert.deepEqual(settled.map((result) => (result.status === "fulfilled" ? result.value : "error")), [200, 200, 200, 200, 200]);
    assert.equal(prompts(), 5);
  });
});
