import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { JsonRpcProvider, getAddress, parseEther } from "ethers";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

import { loadConfig } from "../../src/mcp/config.ts";
import { initPolicy } from "../../src/mcp/policy.ts";
import { startFakeBridge, type FakeBridge } from "./helpers/devchain.ts";

const CHAIN_ID = 11155111;
const OWNER_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const RECIPIENT = getAddress("0x70997970C51812dc3A010C7d01b50e0d17dc79C8");
const temp = mkdtempSync(join(tmpdir(), "wallet-anvil-"));
after(() => rmSync(temp, { recursive: true, force: true }));

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => {
        if (address && typeof address === "object") resolve(address.port);
        else reject(new Error("no port"));
      });
    });
  });
}

async function waitForRpc(url: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }),
      });
      if (response.ok) return;
    } catch {
      // Anvil is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("anvil did not become ready");
}

async function startAnvil(): Promise<{ child: ChildProcess; url: string }> {
  const port = await freePort();
  const child = spawn(
    "anvil",
    ["--port", String(port), "--chain-id", String(CHAIN_ID), "--silent"],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  let stderr = "";
  child.stderr?.on("data", (chunk) => {
    stderr += chunk.toString();
  });
  const url = `http://127.0.0.1:${port}`;
  try {
    await waitForRpc(url);
  } catch (error) {
    child.kill("SIGKILL");
    throw new Error(`${error instanceof Error ? error.message : String(error)}\n${stderr}`);
  }
  return { child, url };
}

async function stopAnvil(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null) return;
  child.kill("SIGTERM");
  await new Promise<void>((resolve) => child.once("exit", () => resolve()));
}

// Never fall through to the default ~/.pi bridge: that is a live Pi session's popup.
// This fake bridge denies every approval.
const bridgeDir = mkdtempSync(join(tmpdir(), "wallet-bridge-"));
let denyBridge: FakeBridge;
before(async () => {
  denyBridge = await startFakeBridge(bridgeDir);
});
after(async () => {
  await denyBridge?.close();
  rmSync(bridgeDir, { recursive: true, force: true });
});

async function connect(env: Record<string, string>): Promise<Client> {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [new URL("../../src/mcp/server.ts", import.meta.url).pathname],
    env: { WALLET_APPROVAL_BRIDGE: denyBridge.file, ...env },
    stderr: "pipe",
  });
  const client = new Client({ name: "wallet-anvil-test", version: "0.1.0" });
  await client.connect(transport);
  return client;
}

async function prepare(client: Client, amount: string) {
  const response = (await client.callTool({
    name: "prepare_payment",
    arguments: { to: RECIPIENT, amount, sessionId: "demo", memo: "invoice 42" },
  })) as { content?: Array<{ text?: string }> };
  return JSON.parse(response.content?.[0]?.text ?? "{}") as {
    status: string;
    txHash?: string;
    payloadHash?: string;
    reasons?: string[];
    message?: string;
  };
}

async function call(client: Client, name: string, args: Record<string, unknown>) {
  const response = (await client.callTool({ name, arguments: args })) as {
    content?: Array<{ text?: string }>;
  };
  return JSON.parse(response.content?.[0]?.text ?? "{}") as Record<string, unknown>;
}

function sessionEnv(
  dir: string,
  anvilUrl: string,
  options: {
    sessionCap: string;
    autoApprove: string;
    perTx: string;
    daily: string;
    showHistory?: boolean;
  },
): Record<string, string> {
  mkdirSync(dir, { recursive: true });
  const contactbook = join(dir, "contacts.json");
  writeFileSync(
    contactbook,
    JSON.stringify([
      {
        id: "alice",
        name: "Alice",
        address: RECIPIENT,
        chain: `eip155:${CHAIN_ID}`,
        aliases: [],
        notes: "",
        createdAt: "2026-11-01T00:00:00.000Z",
        updatedAt: "2026-11-02T00:00:00.000Z",
      },
    ]),
  );
  const env = {
    ...process.env,
    WALLET_DIR: dir,
    WALLET_PRIVATE_KEY: OWNER_KEY,
    EVM_RPC_URL: anvilUrl,
    EVM_CHAIN_ID: String(CHAIN_ID),
    CONTACTBOOK_FILE: contactbook,
    WALLET_POLICY_FILE: join(dir, "policy.json"),
    WALLET_POLICY_KEY_FILE: join(dir, "policy.key"),
    WALLET_LEDGER_FILE: join(dir, "ledger.jsonl"),
    WALLET_AUDIT_FILE: join(dir, "audit.jsonl"),
    WALLET_DRAFT_TTL_MS: "120000",
    WALLET_APPROVAL_TIMEOUT_MS: "5000",
  } as Record<string, string>;

  initPolicy(loadConfig(env), {
    force: true,
    policy: {
      chains: [CHAIN_ID],
      perTxCapWei: options.perTx,
      dailyCapWei: options.daily,
      sessions: [
        {
          id: "demo",
          actions: ["transfer_eth"],
          token: "ETH",
          chainId: CHAIN_ID,
          capWei: options.sessionCap,
          perTxCapWei: options.perTx,
          startsAt: 0,
          expiresAt: 4_102_444_800_000,
        },
      ],
      autoApproveBelowWei: options.autoApprove,
      disclosure: {
        showBalanceToModel: true,
        showHistoryToModel: options.showHistory ?? true,
        maskAddressesInToolOutput: false,
        fetchAvatars: false,
      },
    },
  });
  return env;
}

test("Anvil: a session payment broadcasts, and a restart cannot reset the cap", async () => {
  const anvil = await startAnvil();
  const provider = new JsonRpcProvider(anvil.url, CHAIN_ID);

  const contactbook = join(temp, "contacts.json");
  writeFileSync(
    contactbook,
    JSON.stringify([
      {
        id: "alice",
        name: "Alice",
        address: RECIPIENT,
        chain: `eip155:${CHAIN_ID}`,
        aliases: [],
        notes: "",
        createdAt: "2026-11-01T00:00:00.000Z",
        updatedAt: "2026-11-02T00:00:00.000Z",
      },
    ]),
  );

  const env = {
    ...process.env,
    WALLET_DIR: temp,
    WALLET_PRIVATE_KEY: OWNER_KEY,
    EVM_RPC_URL: anvil.url,
    EVM_CHAIN_ID: String(CHAIN_ID),
    CONTACTBOOK_FILE: contactbook,
    WALLET_POLICY_FILE: join(temp, "policy.json"),
    WALLET_POLICY_KEY_FILE: join(temp, "policy.key"),
    WALLET_LEDGER_FILE: join(temp, "ledger.jsonl"),
    WALLET_AUDIT_FILE: join(temp, "audit.jsonl"),
    WALLET_DRAFT_TTL_MS: "120000",
    WALLET_APPROVAL_TIMEOUT_MS: "5000",
  } as Record<string, string>;

  const config = loadConfig(env);
  initPolicy(config, {
    force: true,
    policy: {
      chains: [CHAIN_ID],
      perTxCapWei: parseEther("0.5").toString(),
      dailyCapWei: parseEther("1").toString(),
      sessions: [
        {
          id: "demo",
          actions: ["transfer_eth"],
          token: "ETH",
          chainId: CHAIN_ID,
          capWei: parseEther("0.1").toString(),
          perTxCapWei: parseEther("0.5").toString(),
          startsAt: 0,
          expiresAt: 4_102_444_800_000,
        },
      ],
      autoApproveBelowWei: parseEther("0.1").toString(),
      disclosure: {
        showBalanceToModel: true,
        showHistoryToModel: true,
        maskAddressesInToolOutput: false,
        fetchAvatars: false,
      },
    },
  });

  let first: Client | undefined;
  let second: Client | undefined;
  try {
    first = await connect(env);
    const sent = await prepare(first, "0.05");
    assert.equal(sent.status, "sent");
    assert.match(sent.txHash ?? "", /^0x[0-9a-f]{64}$/);
    assert.match(sent.payloadHash ?? "", /^0x[0-9a-f]{64}$/);

    const tx = await provider.getTransaction(sent.txHash!);
    assert.ok(tx);
    assert.equal(tx.to?.toLowerCase(), RECIPIENT.toLowerCase());
    assert.equal(tx.value, parseEther("0.05"));

    const disclosure = await call(first, "wallet_disclosure", {});
    assert.equal(disclosure.enabled, true);
    const recent = disclosure.drafts as Array<Record<string, unknown>>;
    assert.equal((recent[0]!.remote as Record<string, unknown>).avatar, "none (local artwork)");

    await first.close();
    first = undefined;

    // A fresh MCP process must still see the 0.05 ETH already spent.
    second = await connect(env);
    const denied = await prepare(second, "0.06");
    assert.equal(denied.status, "denied");
    assert.ok(denied.reasons?.includes("session_cap"), denied.reasons?.join(","));
    assert.equal(denied.txHash, undefined);

    const needsApproval = await call(second, "prepare_payment", { to: RECIPIENT, amount: "0.15" });
    assert.equal(needsApproval.status, "declined");
    const prompt = denyBridge.seen.at(-1);
    assert.equal(prompt?.contactName, "Alice");
    assert.equal(prompt?.recipientSource, "contact book");
    assert.equal(prompt?.recipient, RECIPIENT);

    const ledger = readFileSync(env.WALLET_LEDGER_FILE!, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    assert.equal(ledger.length, 1);
    assert.equal(ledger[0]!.txHash, sent.txHash);
    assert.equal(ledger[0]!.value, parseEther("0.05").toString());

    const auditText = readFileSync(env.WALLET_AUDIT_FILE!, "utf8");
    assert.match(auditText, /"event":"prepare"/);
    assert.match(auditText, /"event":"broadcast"/);
    assert.match(auditText, /"signedCheck":"match"/);
    assert.doesNotMatch(auditText, /invoice 42/);
    assert.doesNotMatch(auditText, /ac0974bec39a17e36/);
    assert.doesNotMatch(JSON.stringify(ledger), /ac0974bec39a17e36/);
  } finally {
    await first?.close().catch(() => undefined);
    await second?.close().catch(() => undefined);
    provider.destroy();
    await stopAnvil(anvil.child);
  }
});

test("concurrent session drafts cannot exceed the session cap", async () => {
  const anvil = await startAnvil();
  const provider = new JsonRpcProvider(anvil.url, CHAIN_ID);
  const env = sessionEnv(join(temp, "concurrent-cap"), anvil.url, {
    sessionCap: parseEther("0.1").toString(),
    autoApprove: parseEther("0.1").toString(),
    perTx: parseEther("0.5").toString(),
    daily: parseEther("1").toString(),
  });
  const client = await connect(env);
  try {
    const [a, b] = await Promise.all([prepare(client, "0.06"), prepare(client, "0.06")]);
    const sent = [a, b].filter((draft) => draft.status === "sent");
    const denied = [a, b].filter((draft) => draft.status === "denied");
    assert.equal(sent.length, 1);
    assert.equal(denied.length, 1);
    assert.ok(denied[0]!.reasons?.includes("session_cap"), denied[0]!.reasons?.join(","));

    const ledger = readFileSync(env.WALLET_LEDGER_FILE!, "utf8").trim().split("\n");
    assert.equal(ledger.length, 1);
  } finally {
    await client.close();
    provider.destroy();
    await stopAnvil(anvil.child);
  }
});

test("serialized sends take distinct nonces", async () => {
  const anvil = await startAnvil();
  const provider = new JsonRpcProvider(anvil.url, CHAIN_ID);
  const env = sessionEnv(join(temp, "serialized-send"), anvil.url, {
    sessionCap: parseEther("0.1").toString(),
    autoApprove: parseEther("0.1").toString(),
    perTx: parseEther("0.5").toString(),
    daily: parseEther("1").toString(),
  });
  const client = await connect(env);
  try {
    const [a, b] = await Promise.all([prepare(client, "0.04"), prepare(client, "0.04")]);
    assert.equal(a.status, "sent", `${a.message ?? ""} ${a.reasons?.join(",") ?? ""}`);
    assert.equal(b.status, "sent", `${b.message ?? ""} ${b.reasons?.join(",") ?? ""}`);

    const txA = await provider.getTransaction(a.txHash as string);
    const txB = await provider.getTransaction(b.txHash as string);
    assert.ok(txA && txB);
    assert.deepEqual([txA.nonce, txB.nonce].sort((left, right) => left - right), [0, 1]);

    const ledger = readFileSync(env.WALLET_LEDGER_FILE!, "utf8").trim().split("\n");
    assert.equal(ledger.length, 2);
  } finally {
    await client.close();
    provider.destroy();
    await stopAnvil(anvil.child);
  }
});

test("showHistoryToModel=false hides aggregate spend and disclosure history", async () => {
  const anvil = await startAnvil();
  const provider = new JsonRpcProvider(anvil.url, CHAIN_ID);
  const env = sessionEnv(join(temp, "disclosure-hidden"), anvil.url, {
    sessionCap: parseEther("0.1").toString(),
    autoApprove: parseEther("0.1").toString(),
    perTx: parseEther("0.5").toString(),
    daily: parseEther("1").toString(),
    showHistory: false,
  });
  const client = await connect(env);
  try {
    const sent = await prepare(client, "0.01");
    assert.equal(sent.status, "sent");

    const status = await call(client, "wallet_status", {});
    assert.equal(status.spent24hNative, undefined);
    assert.equal(status.spent24hWei, undefined);
    assert.equal(status.spent24hByToken, undefined);
    assert.equal(status.reservedWei, undefined);
    assert.equal(status.spendDisclosure, "hidden by policy (showHistoryToModel=false)");

    const sessions = status.sessions as Array<Record<string, unknown>>;
    assert.ok(sessions.length > 0);
    assert.equal(sessions[0]!.remainingCapWei, undefined);

    const disclosure = await call(client, "wallet_disclosure", {});
    assert.equal(disclosure.enabled, false);
  } finally {
    await client.close();
    provider.destroy();
    await stopAnvil(anvil.child);
  }
});

test("an auto-approved payment makes no outbound network call", async () => {
  const anvil = await startAnvil();
  const provider = new JsonRpcProvider(anvil.url, CHAIN_ID);
  const dir = join(temp, "no-network");
  const marker = join(dir, "outbound-marker");
  const env = sessionEnv(dir, anvil.url, {
    sessionCap: parseEther("0.1").toString(),
    autoApprove: parseEther("0.1").toString(),
    perTx: parseEther("0.5").toString(),
    daily: parseEther("1").toString(),
  });
  env.NODE_OPTIONS = `--require ${new URL("./no-network.cjs", import.meta.url).pathname}`;
  env.NO_NETWORK_MARKER = marker;

  const client = await connect(env);
  try {
    const sent = await prepare(client, "0.01");
    assert.equal(sent.status, "sent");
    assert.equal(existsSync(marker), false, "payment must not contact an external service");
  } finally {
    await client.close();
    provider.destroy();
    await stopAnvil(anvil.child);
  }
});

test("unit-suffixed amounts are accepted", async () => {
  const anvil = await startAnvil();
  const provider = new JsonRpcProvider(anvil.url, CHAIN_ID);
  const env = sessionEnv(join(temp, "unit-amount"), anvil.url, {
    sessionCap: parseEther("0.1").toString(),
    autoApprove: parseEther("0.1").toString(),
    perTx: parseEther("0.5").toString(),
    daily: parseEther("1").toString(),
  });
  const client = await connect(env);
  try {
    const response = (await client.callTool({
      name: "prepare_payment",
      arguments: { to: RECIPIENT, amount: "0.05 ETH", sessionId: "demo" },
    })) as { content?: Array<{ text?: string }> };
    const bundle = JSON.parse(response.content?.[0]?.text ?? "{}") as {
      status: string;
      amount?: string;
      txHash?: string;
    };
    assert.equal(bundle.status, "sent");
    assert.equal(bundle.amount, "0.05");
    const tx = await provider.getTransaction(bundle.txHash!);
    assert.ok(tx);
    assert.equal(tx.value, parseEther("0.05"));
  } finally {
    await client.close();
    provider.destroy();
    await stopAnvil(anvil.child);
  }
});

test("contact names are not payment inputs", async () => {
  const anvil = await startAnvil();
  const provider = new JsonRpcProvider(anvil.url, CHAIN_ID);
  const env = sessionEnv(join(temp, "names-rejected"), anvil.url, {
    sessionCap: parseEther("0.1").toString(),
    autoApprove: parseEther("0.1").toString(),
    perTx: parseEther("0.5").toString(),
    daily: parseEther("1").toString(),
  });
  const client = await connect(env);
  try {
    const response = (await client.callTool({
      name: "prepare_payment",
      arguments: { to: "Alice", amount: "0.01" },
    })) as { content?: Array<{ text?: string }> };
    const bundle = JSON.parse(response.content?.[0]?.text ?? "{}") as {
      status: string;
      message?: string;
    };
    assert.equal(bundle.status, "needs_clarification");
    assert.match(bundle.message ?? "", /0x address|ENS name/);
  } finally {
    await client.close();
    provider.destroy();
    await stopAnvil(anvil.child);
  }
});
