import { homedir } from "node:os";
import { join } from "node:path";

import { DEFAULT_SEPOLIA_RPC_URL, SEPOLIA_CHAIN_ID } from "../chains.ts";

export type TorMode = "docker" | "system" | "external";

/**
 * How a proved transaction leaves the device.
 * - public_wallet (library default): the wallet's own 0x signs and pays gas.
 *   Needs no extra network services, but links your public address to the
 *   Railgun transaction.
 * - waku (`make demo` default): a Railgun broadcaster found over the Waku P2P
 *   network signs and pays gas for a fee in the sent token, so your 0x is not
 *   on the transaction. Waku peers see your IP address. No broadcaster means
 *   the send fails; it never falls back to self-signing.
 */
export type BroadcastMode = "public_wallet" | "waku";

/**
 * Private Proof of Innocence.
 * - real (DEFAULT): talk to real POI nodes (REAL_POI_NODE, or
 *   WALLET_SIGNER_POI_NODES), generate spent POIs after each send and refresh
 *   received POIs before balances.
 * - off: start the engine with no POI node (balances scan, spends that need
 *   POI will not work).
 */
export type PoiMode = "real" | "off";

export interface SignerConfig {
    dir: string; // everything the signer owns lives here (chmod 700)
    chainId: number; // pinned; drafts for any other chain are denied
    idleLockMs: number; // lock and wipe keys after this much idle time
    approvalTimeoutMs: number; // a pending approval expires (= declined) after this
    rpcUrls: string[]; // chain RPC(s); reached through Tor unless break-glass
    poiNodes: string[]; // self-hosted or user-chosen POI nodes
    poiMode: PoiMode;
    broadcastMode: BroadcastMode;
    wakuFeeSigners: string[]; // optional trusted broadcaster fee signer(s) for broadcastMode "waku"
    wakuDirect: boolean; // allow Waku (direct libp2p, peers see your IP) while Tor routes RPC
    confirmations: number; // receipts to wait for before a draft is "confirmed"
    receiptTimeoutMs: number; // stop waiting (draft stays "submitted") after this
    torMode: TorMode;
    torSocks: string; // host:port for the SOCKS5 proxy
    torBreakglass: boolean; // developer-only direct-RPC escape; refused in release builds
    explicitTor?: boolean;
    release: boolean;
    railgunDebug: boolean;
}

/**
 * What Waku peers learn, for status output. Waku is raw libp2p and never goes
 * through Tor (WALLET_SIGNER_WAKU_DIRECT=1 is what allows it next to Tor), so
 * peers see the IP address, never the 0x. Undefined when self-signing.
 */
export function wakuPeerNotice(mode: BroadcastMode | "broadcaster"): string | undefined {
    return mode === "public_wallet"
        ? undefined
        : "Waku peers see your IP address (not your 0x): Waku connects directly, not through Tor.";
}

export const REAL_POI_NODE = "https://ppoi.fdi.network";

export function loadConfig(env = process.env): SignerConfig {
    const poiMode: PoiMode = env.WALLET_SIGNER_POI === "off" ? "off" : "real";
    // Library default public_wallet; `make demo` sets WALLET_SIGNER_BROADCAST=waku.
    const broadcastMode: BroadcastMode = env.WALLET_SIGNER_BROADCAST === "waku" ? "waku" : "public_wallet";
    const defaultPoi = poiMode === "real" ? REAL_POI_NODE : "";
    const mode = env.WALLET_SIGNER_TOR_MODE;
    const torMode: TorMode = mode === "docker" || mode === "external" ? mode : "system";
    return {
        // One wallet directory: the signer lives in <WALLET_DIR>/signer.
        dir: env.WALLET_SIGNER_DIR ?? join(env.WALLET_DIR ?? join(homedir(), ".pi", "wallet"), "signer"),
        chainId: Number(env.WALLET_SIGNER_CHAIN_ID ?? SEPOLIA_CHAIN_ID),
        idleLockMs: Number(env.WALLET_SIGNER_IDLE_LOCK_MS ?? 15 * 60_000),
        approvalTimeoutMs: Number(env.WALLET_SIGNER_APPROVAL_TIMEOUT_MS ?? 120_000),
        rpcUrls: (env.WALLET_SIGNER_RPC_URLS || DEFAULT_SEPOLIA_RPC_URL)
            .split(",")
            .map((url) => url.trim())
            .filter(Boolean),
        poiNodes:
            poiMode === "off"
                ? []
                : (env.WALLET_SIGNER_POI_NODES ?? defaultPoi)
                      .split(",")
                      .map((url) => url.trim())
                      .filter(Boolean),
        poiMode,
        broadcastMode,
        wakuFeeSigners: (env.WALLET_SIGNER_WAKU_FEE_SIGNER ?? "")
            .split(",")
            .map((value) => value.trim())
            .filter(Boolean),
        wakuDirect: env.WALLET_SIGNER_WAKU_DIRECT === "1",
        confirmations: Math.max(0, Number(env.WALLET_SIGNER_CONFIRMATIONS ?? 1) || 0),
        receiptTimeoutMs: Number(env.WALLET_SIGNER_RECEIPT_TIMEOUT_MS ?? 120_000),
        torMode,
        // Whole-process routing and the signer must resolve the same endpoint.
        // WALLET_TOR_SOCKS is the canonical process-wide setting; retain the
        // signer-specific name as a backwards-compatible fallback.
        torSocks: env.WALLET_TOR_SOCKS?.trim() || env.WALLET_SIGNER_TOR_SOCKS?.trim() || "127.0.0.1:9050",
        torBreakglass: env.WALLET_SIGNER_TOR_BREAKGLASS === "1",
        explicitTor: env.WALLET_TOR === "1",
        release: env.WALLET_SIGNER_RELEASE === "1",
        railgunDebug: env.WALLET_SIGNER_RAILGUN_DEBUG === "1",
    };
}
