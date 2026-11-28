import { homedir } from "node:os";
import { join } from "node:path";

import { DEFAULT_SEPOLIA_RPC_URL, SEPOLIA_CHAIN_ID } from "../chains.ts";
import { isRelease } from "../vault/release.ts";

export type TorMode = "docker" | "system" | "external";

/**
 * How a proved transaction leaves the device.
 * - public_wallet (DEFAULT): the wallet's own 0x signs and pays gas. Needs no
 *   extra network services, but links your public address to the Railgun
 *   transaction.
 * - waku: a Railgun broadcaster found over the Waku P2P network signs and
 *   pays gas for a fee in the sent token. Needed for real privacy on real
 *   networks. DISABLED BY DEFAULT until we run against real wallets.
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
  dir: string;              // everything the signer owns lives here (chmod 700)
  chainId: number;          // pinned; drafts for any other chain are denied
  idleLockMs: number;       // lock and wipe keys after this much idle time
  approvalTimeoutMs: number;// a pending approval expires (= declined) after this
  rpcUrls: string[];        // chain RPC(s); reached through Tor unless break-glass
  poiNodes: string[];       // self-hosted or user-chosen POI nodes
  poiMode: PoiMode;
  broadcastMode: BroadcastMode;
  wakuFeeSigners: string[]; // trusted broadcaster fee signer(s), required by broadcastMode "waku"
  confirmations: number;    // receipts to wait for before a draft is "confirmed"
  receiptTimeoutMs: number; // stop waiting (draft stays "submitted") after this
  torMode: TorMode;
  torSocks: string;         // host:port for the SOCKS5 proxy
  /**
   * Requested direct-RPC escape. Only honoured under the `test` capability
   * profile; a release process refuses it outright, so setting (or inheriting)
   * the environment variable cannot weaken a real wallet.
   */
  torBreakglass: boolean;
  /** True unless the process declared itself a test process. Not from the env. */
  release: boolean;
  railgunDebug: boolean;
}

export const REAL_POI_NODE = "https://ppoi.fdi.network";

export function loadConfig(env = process.env): SignerConfig {
  const poiMode: PoiMode = env.WALLET_SIGNER_POI === "off" ? "off" : "real";
  // DISABLED BY DEFAULT: set WALLET_SIGNER_BROADCAST=waku for real wallets.
  const broadcastMode: BroadcastMode = env.WALLET_SIGNER_BROADCAST === "waku" ? "waku" : "public_wallet";
  const defaultPoi = poiMode === "real" ? REAL_POI_NODE : "";
  const mode = env.WALLET_SIGNER_TOR_MODE;
  const torMode: TorMode =
    mode === "docker" || mode === "external" ? mode : "system";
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
    confirmations: Math.max(0, Number(env.WALLET_SIGNER_CONFIRMATIONS ?? 1) || 0),
    receiptTimeoutMs: Number(env.WALLET_SIGNER_RECEIPT_TIMEOUT_MS ?? 120_000),
    torMode,
    torSocks: env.WALLET_SIGNER_TOR_SOCKS ?? "127.0.0.1:9050",
    torBreakglass: env.WALLET_SIGNER_TOR_BREAKGLASS === "1",
    // The capability profile, never the environment: an omitted or inherited
    // WALLET_SIGNER_RELEASE must not be able to turn a release wallet into a
    // permissive one.
    release: isRelease(),
    railgunDebug: env.WALLET_SIGNER_RAILGUN_DEBUG === "1",
  };
}
