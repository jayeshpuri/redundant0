import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { Contract, formatUnits } from "ethers";

import {
    approvalBridgeFile,
    hasBridgeToken,
    isLocalBridgeRequest,
    walletStatusSourceSupported,
    type WalletSnapshot,
} from "../bridge.ts";
import { knownTokens } from "./agent/context.ts";
import { shieldedStatusForTui, torConnectedForTui } from "./shielded-tools.ts";
import { runtime } from "./state.ts";

const ERC20_BALANCE = ["function balanceOf(address) view returns (uint256)"];

async function snapshot(details: boolean): Promise<WalletSnapshot> {
    const wallet = runtime.wallet;
    // Slash commands update wallets.json/networks.json in Pi's process, not this
    // MCP process. Adopt those already-approved changes before building the
    // snapshot so an immediate footer refresh does not return stale memory.
    if (wallet) await wallet.syncFromDisk();
    const account = wallet
        ? {
              address: wallet.address,
              chainId: wallet.chainId,
              network: wallet.activeNetwork.name,
          }
        : null;
    const publicBalances = async () => {
        if (!wallet || !account) return [];
        const tokens = knownTokens(account.chainId);
        const primary = tokens.find((token) => token.inPolicy) ?? tokens.find((token) => token.symbol === "USDC");
        const visible = details ? tokens : primary ? [primary] : [];
        const provider = wallet.connected ? wallet.readProvider() : undefined;
        const amount = async (read: () => Promise<bigint>, decimals: number) => {
            try {
                return formatUnits(await read(), decimals);
            } catch {
                return null;
            }
        };
        return Promise.all([
            (async () => ({
                symbol: wallet.activeNetwork.nativeSymbol,
                amount: provider ? await amount(() => provider.getBalance(account.address), 18) : null,
            }))(),
            ...visible.map(async (token) => ({
                symbol: token.symbol,
                amount: provider
                    ? await amount(
                          () => new Contract(token.address, ERC20_BALANCE, provider).balanceOf(account.address),
                          token.decimals,
                      )
                    : null,
            })),
        ]);
    };
    const [balances, torConnected, shielded] = await Promise.all([
        publicBalances(),
        torConnectedForTui(),
        details ? shieldedStatusForTui() : undefined,
    ]);
    if (account && wallet && (account.address !== wallet.address || account.chainId !== wallet.chainId)) {
        throw new Error("Wallet changed during refresh");
    }
    return { account, public: balances, checkedAt: Date.now(), torConnected, shielded };
}

/** Publish a local, read-only source without exposing it as an MCP tool. */
export function startTuiStatus(platform: NodeJS.Platform = process.platform): () => void {
    // Optional status display requires OS ownership attestation. Do not
    // weaken authentication or retry registration forever on other systems.
    // Wallet MCP and human approvals remain available on those platforms.
    if (!walletStatusSourceSupported(platform)) return () => {};
    const token = randomBytes(32).toString("hex");
    const inFlight = new Map<boolean, Promise<WalletSnapshot>>();
    const server = createServer((req, res) => {
        const details = req.url === "/details";
        if (!isLocalBridgeRequest(req) || !hasBridgeToken(req, token)) {
            res.writeHead(401).end();
            return;
        }
        if (req.method !== "GET" || (!details && req.url !== "/status")) {
            res.writeHead(404).end();
            return;
        }
        let pending = inFlight.get(details);
        if (!pending) {
            pending = snapshot(details).finally(() => inFlight.delete(details));
            inFlight.set(details, pending);
        }
        void pending.then(
            (result) =>
                res
                    .writeHead(200, { "content-type": "application/json", "cache-control": "no-store" })
                    .end(JSON.stringify(result)),
            () => res.writeHead(503).end(),
        );
    });
    let announced: string | undefined;
    let announcing = false;
    const announce = async () => {
        const address = server.address();
        if (!address || typeof address === "string" || announcing) return;
        announcing = true;
        try {
            const bridge = JSON.parse(await readFile(approvalBridgeFile(), "utf8"));
            if (
                typeof bridge.url !== "string" ||
                !/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(bridge.url) ||
                typeof bridge.token !== "string" ||
                !/^[a-f0-9]{64}$/.test(bridge.token) ||
                bridge.token === announced
            )
                return;
            const response = await fetch(`${bridge.url}/wallet-status-source`, {
                method: "POST",
                headers: { authorization: `Bearer ${bridge.token}` },
                body: `${process.pid} ${address.port} ${token}`,
                redirect: "error",
                signal: AbortSignal.timeout(2_000),
            });
            if (response.ok) announced = bridge.token;
            await response.body?.cancel();
        } catch {
            // The wallet can run without Pi, and Pi may create its bridge after MCP starts.
        } finally {
            announcing = false;
        }
    };
    server.on("error", () => {
        /* Optional UI; approvals and MCP remain available. */
    });
    server.listen(0, "127.0.0.1", () => void announce()).unref();
    const timer = setInterval(() => void announce(), 2_000).unref();
    return () => {
        clearInterval(timer);
        server.closeAllConnections();
        server.close();
    };
}
