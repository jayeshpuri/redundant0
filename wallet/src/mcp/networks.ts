import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";

import type { WalletMcpConfig } from "./config.ts";
import { isTestnetChain } from "../testnet.ts";

const RpcUrl = z.string().min(1).refine((value) => {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}, "RPC URL must be http(s)");

const ExplorerUrl = z.string().min(1).refine((value) => {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}, "explorer must be http(s)");

const NetworkSchema = z
  .object({
    name: z.string().min(1).max(64),
    chainId: z.number().int().positive(),
    rpcUrl: RpcUrl,
    nativeSymbol: z.string().min(1).max(16).default("ETH"),
    explorer: ExplorerUrl.optional(),
  })
  .strict();

const NetworksFileSchema = z
  .object({
    activeChainId: z.number().int().positive().optional(),
    networks: z.array(NetworkSchema).min(1),
  })
  .strict();

export type NetworkConfig = z.infer<typeof NetworkSchema>;

export interface NetworksFile {
  activeChainId: number;
  networks: NetworkConfig[];
}

export type NetworksErrorCode =
  | "networks_unreadable"
  | "networks_schema"
  | "networks_duplicate_chain"
  | "networks_active_unknown"
  | "networks_no_testnet"
  | "network_not_found";

export class NetworksError extends Error {
  readonly code: NetworksErrorCode;

  constructor(code: NetworksErrorCode, message: string) {
    super(message);
    this.name = "NetworksError";
    this.code = code;
  }
}

export function loadNetworks(config: WalletMcpConfig): NetworksFile {
  if (!existsSync(config.networksFile)) {
    if (!isTestnetChain(config.chainId)) {
      throw new NetworksError(
        "networks_no_testnet",
        `EVM_CHAIN_ID ${config.chainId} is not a test network; this wallet is locked to testnets.`,
      );
    }
    return {
      activeChainId: config.chainId,
      networks: [
        {
          name: `Chain ${config.chainId}`,
          chainId: config.chainId,
          rpcUrl: config.rpcUrl,
          nativeSymbol: "ETH",
        },
      ],
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(config.networksFile, "utf8"));
  } catch (error) {
    throw new NetworksError(
      "networks_unreadable",
      `Cannot parse ${config.networksFile}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const result = NetworksFileSchema.safeParse(parsed);
  if (!result.success) {
    throw new NetworksError(
      "networks_schema",
      `Network config rejected: ${result.error.issues
        .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
        .join("; ")}`,
    );
  }

  const seen = new Set<number>();
  for (const network of result.data.networks) {
    if (seen.has(network.chainId)) {
      throw new NetworksError(
        "networks_duplicate_chain",
        `Duplicate chainId ${network.chainId} in ${config.networksFile}`,
      );
    }
    seen.add(network.chainId);
  }

  // Testnet-only lock: mainnet entries are never loaded.
  const networks = result.data.networks.filter((network) => isTestnetChain(network.chainId));
  for (const skipped of result.data.networks.filter((network) => !isTestnetChain(network.chainId))) {
    console.error(`[pi-wallet] ignoring ${skipped.name} (chain ${skipped.chainId}): this wallet is locked to testnets`);
  }
  if (networks.length === 0) {
    throw new NetworksError("networks_no_testnet", `${config.networksFile} lists no test network; this wallet is locked to testnets.`);
  }
  const testnets = new Set(networks.map((network) => network.chainId));
  let requested = result.data.activeChainId;
  if (requested !== undefined && seen.has(requested) && !isTestnetChain(requested)) {
    console.error(`[pi-wallet] activeChainId ${requested} is not a test network; using ${networks[0]!.name} instead`);
    requested = undefined;
  }
  const activeChainId =
    requested ?? (testnets.has(config.chainId) ? config.chainId : networks[0]!.chainId);

  if (!testnets.has(activeChainId)) {
    throw new NetworksError(
      "networks_active_unknown",
      `activeChainId ${activeChainId} is not one of the configured test networks`,
    );
  }

  return { activeChainId, networks };
}

export function saveNetworks(config: WalletMcpConfig, file: NetworksFile): NetworksFile {
  const result = NetworksFileSchema.safeParse({
    activeChainId: file.activeChainId,
    networks: file.networks,
  });
  if (!result.success) {
    throw new NetworksError(
      "networks_schema",
      `Refusing to save an invalid network config: ${result.error.issues
        .map((issue) => issue.path.join("."))
        .join(", ")}`,
    );
  }
  const body = `${JSON.stringify(result.data, null, 2)}\n`;
  mkdirSync(dirname(config.networksFile), { recursive: true, mode: 0o700 });
  const temp = `${config.networksFile}.${randomBytes(6).toString("hex")}.tmp`;
  writeFileSync(temp, body, { mode: 0o600, flag: "wx" });
  renameSync(temp, config.networksFile);
  chmodSync(config.networksFile, 0o600);
  return {
    activeChainId: result.data.activeChainId ?? file.activeChainId,
    networks: result.data.networks,
  };
}

/** Hide credentials and query strings before showing an RPC URL to the model. */
export function redactRpcUrl(value: string): string {
  try {
    const url = new URL(value);
    if (url.username || url.password) {
      url.username = "***";
      url.password = "";
    }
    if (url.search) url.search = "?***";
    url.hash = "";
    return url.toString();
  } catch {
    return "<invalid rpc url>";
  }
}

export function findNetwork(
  networks: NetworkConfig[],
  input: { chainId?: number; name?: string },
): NetworkConfig | undefined {
  if (input.chainId !== undefined) {
    return networks.find((network) => network.chainId === input.chainId);
  }
  if (input.name !== undefined) {
    const wanted = input.name.trim().toLowerCase();
    return networks.find((network) => network.name.toLowerCase() === wanted);
  }
  return undefined;
}
