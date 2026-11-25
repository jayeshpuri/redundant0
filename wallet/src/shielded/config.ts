import { homedir } from "node:os";
import { join } from "node:path";

export type TorMode = "docker" | "system" | "external";

export interface SignerConfig {
  dir: string;              // everything the signer owns lives here (chmod 700)
  chainId: number;          // pinned; drafts for any other chain are denied
  idleLockMs: number;       // lock and wipe keys after this much idle time
  approvalTimeoutMs: number;// a pending approval expires (= declined) after this
  rpcUrls: string[];        // local verifying RPC (Helios), never a public RPC directly
  simRpc: string;           // local Anvil fork used only for eth_call
  poiNodes: string[];       // self-hosted or user-chosen POI nodes
  torMode: TorMode;
  torSocks: string;         // host:port for the SOCKS5 proxy
  torBreakglass: boolean;   // developer-only direct-RPC escape; refused in release builds
  release: boolean;
  railgunDebug: boolean;
}

export function loadConfig(env = process.env): SignerConfig {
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
    simRpc: env.WALLET_SIGNER_SIM_RPC ?? "http://127.0.0.1:8546",
    poiNodes: (env.WALLET_SIGNER_POI_NODES ?? "https://ppoi.fdi.network")
      .split(",")
      .map((url) => url.trim())
      .filter(Boolean),
    torMode,
    torSocks: env.WALLET_SIGNER_TOR_SOCKS ?? "127.0.0.1:9050",
    torBreakglass: env.WALLET_SIGNER_TOR_BREAKGLASS === "1",
    release: env.WALLET_SIGNER_RELEASE === "1",
    railgunDebug: env.WALLET_SIGNER_RAILGUN_DEBUG === "1",
  };
}
