import { readFileSync, statSync } from "node:fs";

import { loadConfig, type SignerConfig } from "../shielded/config.ts";
import { Keystore } from "../shielded/keystore.ts";
import { PolicyEngine } from "../shielded/policy.ts";
import { Signer } from "../shielded/signer.ts";
import { Store } from "../shielded/store.ts";
import { assertTransport, verifySigningRoute, type TransportStatus } from "../shielded/tor.ts";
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

export async function openRuntime(globals: Globals, command: string): Promise<CliRuntime> {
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
            if (process.env.WALLET_TOR === "0") {
                throw new CliError(
                    EXIT.transport,
                    "Shielded wallet operations require Tor. Run `pi-wallet tor on`, restart, and try again.",
                );
            }
            transport = await assertTransport(cfg, { probeExit: false });
            const { createRailgunBackend } = await import("../shielded/wallet/factory.ts");
            backend = await createRailgunBackend(cfg);
        }
        await backend.start();
        const signer = new Signer(cfg, store, keys, policy, backend);
        const runtime = { cfg, store, keys, signer, backend, transport, release };
        signer.onTransportChecked = (status) => {
            runtime.transport = status;
        };
        return runtime;
    } catch (error) {
        release();
        throw error;
    }
}

/** Automated passphrase input is reserved for funded test environments. */
export function readDemoPassphrase(env: NodeJS.ProcessEnv = process.env): string | undefined {
    if (env.WALLET_SIGNER_DEMO !== "1") return undefined;
    const file = env.WALLET_SIGNER_PASSPHRASE_FILE;
    if (!file) return env.WALLET_SIGNER_PASSPHRASE || undefined;
    try {
        const stat = statSync(file);
        if (!stat.isFile() || (process.platform !== "win32" && (stat.mode & 0o077) !== 0)) {
            throw new CliError(EXIT.usage, "The demo passphrase file must be a private regular file (chmod 600).");
        }
        const passphrase = readFileSync(file, "utf8").trim();
        if (!passphrase) throw new CliError(EXIT.usage, "The demo passphrase file is empty.");
        return passphrase;
    } catch (error) {
        if (error instanceof CliError) throw error;
        throw new CliError(EXIT.usage, "Could not read the demo passphrase file. Check WALLET_SIGNER_PASSPHRASE_FILE.");
    }
}

export async function unlock(signer: Signer, keys: Keystore): Promise<void> {
    if (signer.isUnlocked()) return;
    if (!keys.isInitialised()) {
        throw new CliError(EXIT.locked, "No wallet yet. Run `pi-wallet init` or `pi-wallet import --file ...`.");
    }
    const passphrase = readDemoPassphrase() ?? (await askSecret("Passphrase: "));
    if (!passphrase) throw new CliError(EXIT.locked, "No passphrase supplied.");
    try {
        await signer.unlock(passphrase);
    } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        throw new CliError(EXIT.locked, `Unlock failed: ${detail}`);
    }
}

/** Read-only startup may be cheap, but a proposal needs an accurate disclosure. */
export async function requireTransport(runtime: CliRuntime): Promise<void> {
    if (!runtime.transport) return;
    try {
        runtime.transport = await verifySigningRoute(runtime.cfg);
    } catch (error) {
        throw new CliError(
            EXIT.transport,
            `Privacy transport unavailable: ${error instanceof Error ? error.message : String(error)}`,
        );
    }
}
