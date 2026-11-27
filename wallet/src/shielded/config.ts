import { homedir } from "node:os";
import { join } from "node:path";

export type TorMode = "docker" | "system" | "external";

/**
 * How a proved transaction leaves the device.
 * - public_wallet (DEFAULT): the wallet's own 0x signs and pays gas. Works on
 *   a local Anvil fork with no network services, but links your public
 *   address to the Railgun transaction.
 * - waku: a Railgun broadcaster found over the Waku P2P network signs and
 *   pays gas for a fee in the sent token. Needed for real privacy on real
 *   networks. DISABLED BY DEFAULT until we run against real wallets.
 */
export type BroadcastMode = "public_wallet" | "waku";

/**
 * Private Proof of Innocence.
 * - dev (DEFAULT): use WALLET_SIGNER_POI_NODES as given (scripts/dev-poi.ts on
 *   the local fork; refused unless every RPC is Anvil). No POI proof work is
 *   started by the wallet itself.
 * - real: talk to real POI nodes, generate spent POIs after each send and
 *   refresh received POIs before balances. DISABLED BY DEFAULT until we run
 *   against real wallets.
 * - off: start the engine with no POI node (balances scan, spends that need
 *   POI will not work).
 */
export type PoiMode = "dev" | "real" | "off";

export interface SignerConfig {
  dir: string;              // everything the signer owns lives here (chmod 700)
  chainId: number;          // pinned; drafts for any other chain are denied
  idleLockMs: number;       // lock and wipe keys after this much idle time
  approvalTimeoutMs: number;// a pending approval expires (= declined) after this
  rpcUrls: string[];        // chain RPC(s); reached through Tor unless break-glass
  simRpc: string;           // local Anvil fork used only for eth_call ("" = use rpcUrls[0])
  poiNodes: string[];       // self-hosted or user-chosen POI nodes
  poiMode: PoiMode;
  broadcastMode: BroadcastMode;
  wakuFeeSigners: string[]; // trusted broadcaster fee signer(s), required by broadcastMode "waku"
  confirmations: number;    // receipts to wait for before a draft is "confirmed"
  receiptTimeoutMs: number; // stop waiting (draft stays "submitted") after this
  torMode: TorMode;
  torSocks: string;         // host:port for the SOCKS5 proxy
  torBreakglass: boolean;   // developer-only direct-RPC escape; refused in release builds
  release: boolean;
  railgunDebug: boolean;
  swapRouter?: string;      // demo only: private-swap router on a local Anvil fork ("" = pinned router)
}

export const REAL_POI_NODE = "https://ppoi.fdi.network";
export const DEV_POI_NODE = "http://127.0.0.1:8547";

export function loadConfig(env = process.env): SignerConfig {
  const poiMode: PoiMode =
    env.WALLET_SIGNER_POI === "real" || env.WALLET_SIGNER_POI === "off" ? env.WALLET_SIGNER_POI : "dev";
  // DISABLED BY DEFAULT: set WALLET_SIGNER_BROADCAST=waku for real wallets.
  const broadcastMode: BroadcastMode = env.WALLET_SIGNER_BROADCAST === "waku" ? "waku" : "public_wallet";
  const defaultPoi = poiMode === "real" ? REAL_POI_NODE : poiMode === "dev" ? DEV_POI_NODE : "";
  const mode = env.WALLET_SIGNER_TOR_MODE;
  const torMode: TorMode =
    mode === "docker" || mode === "external" ? mode : "system";
  return {
    dir: env.WALLET_SIGNER_DIR ?? join(homedir(), ".pi", "wallet-signer"),
    chainId: Number(env.WALLET_SIGNER_CHAIN_ID ?? 11155111), // Sepolia (an Anvil fork of Sepolia keeps this id)
    idleLockMs: Number(env.WALLET_SIGNER_IDLE_LOCK_MS ?? 15 * 60_000),
    approvalTimeoutMs: Number(env.WALLET_SIGNER_APPROVAL_TIMEOUT_MS ?? 120_000),
    rpcUrls: (env.WALLET_SIGNER_RPC_URLS ?? "http://127.0.0.1:8545")
      .split(",")
      .map((url) => url.trim())
      .filter(Boolean),
    // Empty = simulate on rpcUrls[0]. A separate fork only works if it shares state.
    simRpc: env.WALLET_SIGNER_SIM_RPC ?? "",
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
    release: env.WALLET_SIGNER_RELEASE === "1",
    railgunDebug: env.WALLET_SIGNER_RAILGUN_DEBUG === "1",
    swapRouter: env.WALLET_SIGNER_SWAP_ROUTER ?? "",
  };
}
