import type { SignerConfig } from "../config.ts";
import type { WalletBackend } from "./backend.ts";

/** Builds the real Railgun backend from signer config. Loaded lazily: the SDK is heavy. */
export async function createRailgunBackend(cfg: SignerConfig): Promise<WalletBackend> {
    const { RailgunBackend } = await import("./railgun.ts");
    return new RailgunBackend({
        dir: cfg.dir,
        chainId: cfg.chainId,
        rpcUrls: cfg.rpcUrls,
        poiNodes: cfg.poiNodes,
        poiMode: cfg.poiMode,
        broadcastMode: cfg.broadcastMode,
        wakuFeeSigners: cfg.wakuFeeSigners,
        wakuDirect: cfg.wakuDirect,
        debug: cfg.railgunDebug,
    });
}
