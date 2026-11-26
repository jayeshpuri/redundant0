#!/usr/bin/env node
/**
 * Human-only setup for the in-process shielded wallet. There is no web UI:
 * run this in a terminal, then start Pi/the MCP server with the same
 * WALLET_SIGNER_DIR. The passphrase file is read-only and 0600.
 *
 *   create   create a wallet, print the recovery phrase once
 *   import   import from WALLET_SIGNER_MNEMONIC_FILE (0600)
 *   status   show wallet/lock state
 */
import { existsSync, readFileSync } from "node:fs";

import { loadConfig } from "../src/shielded/config.ts";
import { Keystore } from "../src/shielded/keystore.ts";
import { PolicyEngine } from "../src/shielded/policy.ts";
import { Signer } from "../src/shielded/signer.ts";
import { Store } from "../src/shielded/store.ts";
import { assertTransport } from "../src/shielded/tor.ts";
import type { WalletBackend } from "../src/shielded/wallet/backend.ts";
import { MockBackend } from "../src/shielded/wallet/mock.ts";

const cfg = loadConfig();
const store = new Store(cfg.dir);
const keys = new Keystore(store, cfg.idleLockMs);
const policy = new PolicyEngine(store, keys);

const command = process.argv[2] ?? "status";

if (command === "status") {
  console.log(
    JSON.stringify(
      {
        dir: cfg.dir,
        chainId: cfg.chainId,
        hasWallet: store.getMeta("walletId") !== undefined,
        publicAddress: store.getMeta("publicAddress") ?? null,
        railgunAddress: store.getMeta("railgunAddress") ?? null,
        passphraseFile: process.env.WALLET_SIGNER_PASSPHRASE_FILE ?? null,
      },
      null,
      2,
    ),
  );
  process.exit(0);
}

if (command === "create" || command === "import") {
  if (process.env.WALLET_SHIELDED_BACKEND !== "mock" && process.env.WALLET_SHIELDED_BACKEND !== "devnet") {
    console.error("[signer] starting the Railgun engine; quick-sync over Tor can take several minutes...");
  }
}
const backend = await makeBackend();
await backend.start();
if (command === "create" || command === "import") console.error("[signer] engine ready.");
const signer = new Signer(cfg, store, keys, policy, backend);

try {
  if (command === "create") {
    if (!process.stdout.isTTY) {
      throw new Error(
        "Refusing to print the recovery phrase when stdout is not a TTY. Run this in a terminal.",
      );
    }
    const { mnemonic, info } = await signer.createWallet(passphrase());
    console.log("Wallet created. Write this recovery phrase down now; it is shown once.");
    console.log(mnemonic);
    console.log(`Private 0zk: ${info.railgunAddress}`);
    console.log(`Public 0x:   ${info.publicAddress}`);
  } else if (command === "import") {
    const file = process.env.WALLET_SIGNER_MNEMONIC_FILE;
    if (!file || !existsSync(file)) {
      throw new Error("Set WALLET_SIGNER_MNEMONIC_FILE to a 0600 file containing the recovery phrase.");
    }
    const info = await signer.importWallet(passphrase(), readFileSync(file, "utf8").trim());
    console.log(`Imported. Private 0zk: ${info.railgunAddress}`);
    console.log(`Public 0x:   ${info.publicAddress}`);
  } else {
    throw new Error(`unknown command "${command}" (create|import|status)`);
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
} finally {
  signer.lock();
  // The Railgun engine keeps polling the RPC, so the process never exits on
  // its own: stop it (bounded, in case shutdown hangs) and exit explicitly.
  await Promise.race([
    backend.stop().catch(() => undefined),
    new Promise((resolve) => setTimeout(resolve, 5_000).unref()),
  ]);
  process.exit(process.exitCode ?? 0);
}

async function makeBackend(): Promise<WalletBackend> {
  if (process.env.WALLET_SHIELDED_BACKEND === "mock") {
    console.error("[wallet] mock backend: no chain, no real keys");
    return new MockBackend();
  }
  if (process.env.WALLET_SHIELDED_BACKEND === "devnet") {
    console.error("[wallet] devnet backend: simulated pool on local Anvil, no ZK proofs");
    const { createDevnetBackend } = await import("../src/shielded/wallet/factory.ts");
    return await createDevnetBackend(cfg);
  }
  const transport = await assertTransport(cfg);
  console.error(`[wallet] transport: ${transport.mode}/${transport.endpoint} -> ${transport.detail}`);
  const { createRailgunBackend } = await import("../src/shielded/wallet/factory.ts");
  return await createRailgunBackend(cfg);
}

function passphrase(): string {
  const file = process.env.WALLET_SIGNER_PASSPHRASE_FILE;
  if (file) {
    if (!existsSync(file)) throw new Error(`passphrase file not found: ${file}`);
    return readFileSync(file, "utf8").trim();
  }
  const inline = process.env.WALLET_SIGNER_PASSPHRASE;
  if (inline) return inline;
  throw new Error(
    "Set WALLET_SIGNER_PASSPHRASE_FILE (0600) or WALLET_SIGNER_PASSPHRASE. " +
      "Do not paste the passphrase into chat.",
  );
}
