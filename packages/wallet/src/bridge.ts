import { homedir } from "node:os";
import { join } from "node:path";
import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";

export interface ApprovalBridgeInfo {
    url: string;
    token: string;
    pid?: number;
}

/** Where Pi writes the local approval bridge endpoint. Both sides read this. */
export function approvalBridgeFile(env: NodeJS.ProcessEnv = process.env): string {
    return env.WALLET_APPROVAL_BRIDGE ?? join(env.WALLET_DIR ?? join(homedir(), ".pi", "wallet"), "approval.json");
}

export function isLocalBridgeRequest(req: IncomingMessage): boolean {
    return req.socket.localAddress === "127.0.0.1" && req.headers.host === `127.0.0.1:${req.socket.localPort}`;
}

export function hasBridgeToken(req: IncomingMessage, token: string): boolean {
    const expected = Buffer.from(`Bearer ${token}`);
    const actual = Buffer.from(req.headers.authorization ?? "");
    return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export interface BalanceLine {
    symbol: string;
    amount: string | null;
}

export interface WalletStatusSource {
    port: number;
    token: string;
}

export interface WalletSnapshot {
    account: { address: string; chainId: number; network: string } | null;
    public: BalanceLine[];
    checkedAt: number;
    /** Wallet routing is enabled and its local Tor SOCKS proxy is reachable. */
    torConnected?: boolean;
    shielded?: {
        chainId: number;
        state: "locked" | "unavailable" | "ready";
        balances: BalanceLine[];
    };
}
