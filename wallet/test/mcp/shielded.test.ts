import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";

import { Keystore } from "../../src/shielded/keystore.ts";
import { PolicyEngine } from "../../src/shielded/policy.ts";
import { Signer } from "../../src/shielded/signer.ts";
import { Store } from "../../src/shielded/store.ts";
import { MockBackend } from "../../src/shielded/wallet/mock.ts";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const temp = mkdtempSync(join(tmpdir(), "shielded-mcp-"));
after(() => rmSync(temp, { recursive: true, force: true }));

async function connect(env: Record<string, string> = {}): Promise<Client> {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [new URL("../../src/mcp/server.ts", import.meta.url).pathname],
    env: {
      ...process.env,
      WALLET_DIR: temp,
      EVM_CHAIN_ID: "11155111",
      CONTACTBOOK_FILE: join(temp, "contacts.json"),
      WALLET_SIGNER_DIR: join(temp, "signer"),
      WALLET_SIGNER_CHAIN_ID: "11155111",
      WALLET_SHIELDED_BACKEND: "mock",
      WALLET_APPROVAL_TIMEOUT_MS: "1000",
      ...env,
    },
    stderr: "pipe",
  });
  const client = new Client({ name: "shielded-mcp-test", version: "0.1.0" });
  await client.connect(transport);
  return client;
}

async function call(client: Client, name: string, args: Record<string, unknown>) {
  const response = (await client.callTool({ name, arguments: args })) as {
    content?: Array<{ text?: string }>;
    isError?: boolean;
  };
  return JSON.parse(response.content?.[0]?.text ?? "{}") as Record<string, unknown>;
}

test("privacy_status reports the disabled signer actionably", async () => {
  const client = await connect({ WALLET_SIGNER_ENABLED: "0" });
  try {
    const result = await call(client, "privacy_status", {});
    assert.equal(result.configured, false);
    assert.match(String(result.error), /demo-private\.sh/);
  } finally {
    await client.close();
  }
});

test("shielded tools run in-process and fail closed while locked", async () => {
  const client = await connect({ WALLET_SIGNER_ENABLED: "1" });
  try {
    const status = await call(client, "privacy_status", {});
    assert.equal(status.configured, true);
    assert.equal(status.enabled, true);
    assert.equal(status.hasWallet, false);
    assert.equal(status.unlocked, false);

    const shield = await call(client, "shield", { token: "USDC", amount: "20" });
    assert.equal(shield.status, "denied");
    assert.match(String(shield.message), /locked/);

    const missing = await call(client, "private_transfer", { token: "USDC", amount: "5" });
    assert.equal(missing.status, "failed");
    assert.deepEqual(missing.reasons, ["recipient_required"]);

    const unknown = await call(client, "private_draft_status", { id: "a".repeat(24) });
    assert.equal(unknown.status, "failed");
    assert.match(String(unknown.message), /unknown draft/);
  } finally {
    await client.close();
  }
});


test("shielded tools fail closed when Tor is down and no break-glass is set", async () => {
  // Real railgun path (not the mock backend): no SOCKS proxy is listening and
  // WALLET_SIGNER_TOR_BREAKGLASS is unset, so every shielded entry point must
  // refuse instead of falling back to direct RPC.
  const client = await connect({
    WALLET_SIGNER_ENABLED: "1",
    WALLET_SHIELDED_BACKEND: "railgun",
    WALLET_SIGNER_TOR_MODE: "external",
    WALLET_SIGNER_TOR_SOCKS: "127.0.0.1:1",
    WALLET_SIGNER_TOR_BREAKGLASS: "",
  });
  try {
    const status = await call(client, "privacy_status", {});
    assert.equal(status.configured, false);
    assert.match(String(status.error), /Tor is not ready/);

    const shield = await call(client, "shield", { token: "USDC", amount: "20" });
    assert.equal(shield.status, "failed");
    assert.deepEqual(shield.reasons, ["shielded_unavailable"]);
    assert.match(String(shield.message), /Tor is not ready/);

    const transfer = await call(client, "private_transfer", {
      token: "USDC",
      amount: "5",
      recipient: "0zk1" + "q".repeat(120),
    });
    assert.equal(transfer.status, "failed");
    assert.deepEqual(transfer.reasons, ["shielded_unavailable"]);
    assert.match(String(transfer.message), /Tor is not ready/);
  } finally {
    await client.close();
  }
});


test("a saved 0zk contact resolves before the signer sees it", async () => {
  const signerDir = join(temp, "signer-contact");
  const store = new Store(signerDir);
  const keys = new Keystore(store, 0);
  const signer = new Signer(
    {
      dir: signerDir,
      chainId: 11155111,
      idleLockMs: 0,
      approvalTimeoutMs: 60_000,
      rpcUrls: ["http://127.0.0.1:1"],
      simRpc: ["http://127.0.0.1:1"],
      poiNodes: [],
      torMode: "docker",
      torSocks: "127.0.0.1:1",
      torBreakglass: false,
      release: false,
      railgunDebug: false,
    } as never,
    store,
    keys,
    new PolicyEngine(store, keys),
    new MockBackend(),
  );
  await signer.createWallet("correct horse battery");
  signer.lock();

  const passFile = join(temp, "contact-passphrase");
  writeFileSync(passFile, "correct horse battery", { mode: 0o600 });
  const contactFile = join(temp, "contacts-0zk.json");
  const now = new Date().toISOString();
  writeFileSync(
    contactFile,
    JSON.stringify([
      {
        id: "alice-private",
        name: "Alice",
        address: "0zk1" + "q".repeat(120),
        chain: "eip155:11155111",
        aliases: [],
        notes: "",
        verification: "user_confirmed",
        verifiedAt: now,
        createdAt: now,
        updatedAt: now,
      },
    ]),
  );

  const client = await connect({
    WALLET_SIGNER_ENABLED: "1",
    WALLET_SIGNER_DIR: signerDir,
    WALLET_SIGNER_DEMO: "1",
    WALLET_SIGNER_PASSPHRASE_FILE: passFile,
    CONTACTBOOK_FILE: contactFile,
  });
  try {
    const result = await call(client, "private_transfer", {
      token: "USDC",
      amount: "5",
      recipient: "Alice",
    });
    assert.equal(result.status, "pending_approval", JSON.stringify(result));
  } finally {
    await client.close();
  }
});
