import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { Contract, formatUnits } from "ethers";

import type { StatusSourceInfo } from "../status-source-channel.ts";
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
/** Per balance read, kept under the footer's fetch timeouts (5 s status, 20 s details). */
export const STATUS_READ_TIMEOUT_MS = 3_500;
export const STATUS_DETAILS_READ_TIMEOUT_MS = 15_000;

async function snapshot(details: boolean): Promise<WalletSnapshot> {
    const wallet = runtime.wallet;
    // Slash commands update wallets.json/networks.json in Pi's process, not this
    // MCP process. Adopt those already-approved changes before building the
    // snapshot so an immediate footer refresh does not return stale memory.
    // Adopting a /networks change verifies the new RPC, which can take seconds
    // over Tor: let it finish in the background rather than miss the footer's
    // 5 s window (the account check below catches a switch mid-refresh).
    if (wallet)
        await Promise.race([wallet.syncFromDisk(), new Promise((resolve) => setTimeout(resolve, 1_500).unref())]);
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
        // The footer gives /status 5 s (/details 20 s). A slow Tor circuit or a
        // throttled RPC (ethers keeps retrying HTTP 429) must not make the whole
        // snapshot miss that window: the footer would then show "Wallet
        // unavailable" instead of the account with a stale balance.
        const readTimeoutMs = details ? STATUS_DETAILS_READ_TIMEOUT_MS : STATUS_READ_TIMEOUT_MS;
        const amount = async (read: () => Promise<bigint>, decimals: number) => {
            let timer: ReturnType<typeof setTimeout> | undefined;
            try {
                const timeout = new Promise<never>((_, reject) => {
                    timer = setTimeout(() => reject(new Error("balance read timed out")), readTimeoutMs);
                });
                return formatUnits(await Promise.race([read(), timeout]), decimals);
            } catch {
                return null;
            } finally {
                clearTimeout(timer);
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

/** Wait for the loopback listener before advertising it over private stdio. */
let currentSource: Promise<StatusSourceInfo | undefined> | undefined;
export function currentTuiStatusSource(): Promise<StatusSourceInfo | undefined> | undefined {
    return currentSource;
}

/** Publish a local, read-only source without exposing it as an MCP tool. */
export function startTuiStatus(platform: NodeJS.Platform = process.platform): () => void {
    // The endpoint itself is safe on every platform: loopback-only, gated by
    // its own random token, and limited to what `wallet_status` already
    // returns. What differs by platform is how Pi learns its address. On
    // Linux a standalone `pi-wallet mcp` self-registers through the bridge,
    // and that announcement requires /proc socket-ownership attestation: do
    // not weaken it or retry forever. Everywhere else (and also on Linux
    // under `make demo`) the extension asks over its private stdio
    // connection, where the pipe itself is the attestation.
    const attested = walletStatusSourceSupported(platform);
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
    let resolve!: (source: StatusSourceInfo | undefined) => void;
    const ready = new Promise<StatusSourceInfo | undefined>((done) => {
        resolve = done;
    });
    currentSource = ready;
    server.on("error", () => resolve(undefined)); // Optional UI; approvals and MCP remain available.
    server
        .listen(0, "127.0.0.1", () => {
            const address = server.address();
            resolve(address && typeof address !== "string" ? { port: address.port, token } : undefined);
            if (attested) void announce();
        })
        .unref();
    const timer = attested ? setInterval(() => void announce(), 2_000).unref() : undefined;
    return () => {
        if (currentSource === ready) currentSource = undefined;
        resolve(undefined);
        if (timer) clearInterval(timer);
        server.closeAllConnections();
        server.close();
    };
}
