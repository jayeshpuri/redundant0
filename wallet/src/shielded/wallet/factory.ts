import type { SignerConfig } from "../config.ts";
import type { WalletBackend } from "./backend.ts";

/** Builds the real Railgun backend from signer config. Loaded lazily: the SDK is heavy. */
export async function createRailgunBackend(cfg: SignerConfig): Promise<WalletBackend> {
  const { RailgunBackend } = await import("./railgun.ts");
  return new RailgunBackend({
    dir: cfg.dir,
    chainId: cfg.chainId,
    rpcUrls: cfg.rpcUrls,
    simRpc: cfg.simRpc,
    poiNodes: cfg.poiNodes,
    poiMode: cfg.poiMode,
    broadcastMode: cfg.broadcastMode,
    wakuFeeSigners: cfg.wakuFeeSigners,
    debug: cfg.railgunDebug,
    swapRouter: cfg.swapRouter || undefined,
  });
}

/** Simulated pool on local Anvil for `make demo` (see devnet.ts). */
export async function createDevnetBackend(cfg: SignerConfig, env = process.env): Promise<WalletBackend> {
  const { DevnetShieldedBackend } = await import("./devnet.ts");
  const escrowKey = env.WALLET_SIGNER_DEVNET_ESCROW_KEY;
  const contracts = env.WALLET_SIGNER_DEVNET_CONTRACTS;
  if (!escrowKey || !contracts) {
    throw new Error("WALLET_SHIELDED_BACKEND=devnet needs WALLET_SIGNER_DEVNET_ESCROW_KEY and WALLET_SIGNER_DEVNET_CONTRACTS (set by make demo)");
  }
  return new DevnetShieldedBackend({
    dir: cfg.dir,
    chainId: cfg.chainId,
    rpcUrl: cfg.rpcUrls[0]!,
    escrowKey,
    contracts: JSON.parse(contracts) as { usdc: string; weth: string; router?: string },
  });
}
