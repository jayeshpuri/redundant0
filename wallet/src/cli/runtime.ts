import { existsSync, readFileSync } from "node:fs";

import { loadConfig, type SignerConfig } from "../shielded/config.ts";
import { Keystore } from "../shielded/keystore.ts";
import { PolicyEngine } from "../shielded/policy.ts";
import { Signer } from "../shielded/signer.ts";
import { Store } from "../shielded/store.ts";
import { assertTransport, checkTransport, type TransportStatus } from "../shielded/tor.ts";
import type { WalletBackend } from "../shielded/wallet/backend.ts";
import { MockBackend } from "../shielded/wallet/mock.ts";
import { acquireWalletLock } from "./lock.ts";
import { CliError, EXIT, askSecret, type Globals } from "./io.ts";

export interface CliRuntime {
  cfg: SignerConfig;
  store: Store;
  keys: Keystore;
  signer: Signer;
  backend: WalletBackend;
  transport?: TransportStatus;
  release: () => void;
}

export function configFor(globals: Globals): SignerConfig {
  const env = {
    ...process.env,
    ...(globals.dir ? { WALLET_SIGNER_DIR: globals.dir } : {}),
    ...(globals.chain ? { WALLET_SIGNER_CHAIN_ID: String(globals.chain) } : {}),
  };
  return loadConfig(env);
}

export async function openRuntime(
  globals: Globals,
  command: string,
): Promise<CliRuntime> {
  const cfg = configFor(globals);
  const release = acquireWalletLock(cfg.dir, command);
  try {
    const store = new Store(cfg.dir);
    const keys = new Keystore(store, cfg.idleLockMs);
    const policy = new PolicyEngine(store, keys);

    let backend: WalletBackend;
    let transport: TransportStatus | undefined;
    if (process.env.WALLET_SHIELDED_BACKEND === "mock") {
      backend = new MockBackend();
    } else if (process.env.WALLET_SHIELDED_BACKEND === "devnet") {
      const { createDevnetBackend } = await import("../shielded/wallet/factory.ts");
      backend = await createDevnetBackend(cfg);
    } else {
      transport = await assertTransport(cfg, { probeExit: false });
      const { createRailgunBackend } = await import("../shielded/wallet/factory.ts");
      backend = await createRailgunBackend(cfg);
    }
    await backend.start();
    const signer = new Signer(cfg, store, keys, policy, backend);
    return { cfg, store, keys, signer, backend, transport, release };
  } catch (error) {
    release();
    throw error;
  }
}

export async function unlock(signer: Signer, keys: Keystore): Promise<void> {
  if (signer.isUnlocked()) return;
  if (!keys.isInitialised()) {
    throw new CliError(EXIT.locked, "No wallet yet. Run `pi-wallet init` or `pi-wallet import --file ...`.");
  }
  const demo = process.env.WALLET_SIGNER_DEMO === "1";
  const inline = demo ? process.env.WALLET_SIGNER_PASSPHRASE : undefined;
  const file = demo ? process.env.WALLET_SIGNER_PASSPHRASE_FILE : undefined;
  const passphrase =
    inline ??
    (file && existsSync(file)
      ? readFileSync(file, "utf8").trim()
      : await askSecret("Passphrase: "));
  if (!passphrase) throw new CliError(EXIT.locked, "No passphrase supplied.");
  try {
    await signer.unlock(passphrase);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new CliError(EXIT.locked, `Unlock failed: ${detail}`);
  }
}

/** Cheap fail-closed check before every proposal. */
export async function requireTransport(runtime: CliRuntime): Promise<void> {
  if (!runtime.transport) return;
  const current = await checkTransport(runtime.cfg, { probeExit: false });
  runtime.transport = current;
  if (!current.ready) {
    throw new CliError(EXIT.transport, `Privacy transport unavailable: ${current.detail}`);
  }
}
