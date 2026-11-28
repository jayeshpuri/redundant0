import { loadConfig as loadWalletConfig } from "../mcp/config.ts";
import { loadConfig, type SignerConfig } from "../shielded/config.ts";
import { VaultService } from "../vault/service.ts";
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

/**
 * Refuse the removed unattended-unlock variables loudly. They used to let a
 * passphrase sit in a file or the environment so a funded wallet could sign
 * with nobody present; nothing reads them now, and a stale value in a shell
 * profile should be an error rather than a silent no-op.
 */
export function refuseUnattendedPassphrase(env: NodeJS.ProcessEnv = process.env): void {
  if (env.WALLET_SIGNER_PASSPHRASE_FILE || env.WALLET_SIGNER_PASSPHRASE) {
    throw new CliError(
      EXIT.usage,
      "WALLET_SIGNER_PASSPHRASE_FILE and WALLET_SIGNER_PASSPHRASE are no longer read: a passphrase on disk or in the environment unlocks a funded wallet with no one present. Unset them; you will be asked for the passphrase when it is needed.",
    );
  }
}

/**
 * Unlock the shielded signer for this command. The passphrase comes from the
 * masked prompt and nowhere else.
 *
 * The Railgun engine needs its key resident to load a wallet and scan
 * balances, so this unlock lasts for the command (or until the idle lock
 * fires) rather than for a single operation. Shielded actions that produce a
 * signature still take their own fresh confirmation before anything is
 * signed.
 */
export async function unlock(signer: Signer, keys: Keystore): Promise<void> {
  refuseUnattendedPassphrase();
  if (signer.isUnlocked()) return;
  if (!keys.isInitialised()) {
    throw new CliError(EXIT.locked, "No shielded wallet yet. Run `pi-wallet init` or `pi-wallet restore --shielded`.");
  }
  // The wallet password unlocks the vault; the vault yields the shielded
  // signer's secret. The human never has a second passphrase.
  const password = await askSecret("Wallet password: ");
  if (!password) throw new CliError(EXIT.locked, "No password supplied.");
  const vault = new VaultService({ walletDir: loadWalletConfig().walletDir });
  try {
    await vault.withShieldedSecret(password, (secret) => signer.unlock(secret));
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
