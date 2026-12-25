import { homedir } from "node:os";
import { readdirSync, readFileSync, readlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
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

const WALLET_MCP_ENTRY = resolve(dirname(fileURLToPath(import.meta.url)), "mcp", "server.ts");

function processParent(pid: number): number | undefined {
    const status = readFileSync(`/proc/${pid}/status`, "utf8");
    const match = /^PPid:\s+(\d+)$/m.exec(status);
    return match ? Number(match[1]) : undefined;
}

function isDescendantOf(pid: number, ancestor: number): boolean {
    const seen = new Set<number>();
    let current: number | undefined = pid;
    while (current && !seen.has(current)) {
        if (current === ancestor) return true;
        seen.add(current);
        current = processParent(current);
    }
    return false;
}

function isWalletMcpProcess(pid: number): boolean {
    const args = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").filter(Boolean);
    return args.some((arg) => resolve(arg) === WALLET_MCP_ENTRY);
}

function tcpSocketInode(localPort: number, remotePort: number, state: "01" | "0A"): string | undefined {
    for (const table of ["/proc/net/tcp", "/proc/net/tcp6"]) {
        const lines = readFileSync(table, "utf8").trim().split("\n").slice(1);
        for (const line of lines) {
            const fields = line.trim().split(/\s+/);
            const local = fields[1]?.split(":");
            const remote = fields[2]?.split(":");
            if (
                (local?.[0] === "0100007F" || local?.[0] === "0000000000000000FFFF00000100007F") &&
                (state === "0A" || remote?.[0] === "0100007F" || remote?.[0] === "0000000000000000FFFF00000100007F") &&
                Number.parseInt(local?.[1] ?? "", 16) === localPort &&
                Number.parseInt(remote?.[1] ?? "", 16) === remotePort &&
                fields[3] === state
            ) {
                return fields[9];
            }
        }
    }
    return undefined;
}

function processOwnsSocket(pid: number, inode: string): boolean {
    return readdirSync(`/proc/${pid}/fd`).some((fd) => {
        try {
            return readlinkSync(`/proc/${pid}/fd/${fd}`) === `socket:[${inode}]`;
        } catch {
            return false;
        }
    });
}

/**
 * Bind a status-source registration to the wallet MCP process using Linux
 * socket ownership. The bearer token alone is deliberately insufficient.
 */
export function walletStatusSourceSupported(platform: NodeJS.Platform = process.platform): boolean {
    return platform === "linux";
}

export function isWalletStatusSource(req: IncomingMessage, pid: number, port: number): boolean {
    if (!walletStatusSourceSupported() || !Number.isSafeInteger(pid) || pid < 1) return false;
    const clientPort = req.socket.remotePort;
    const bridgePort = req.socket.localPort;
    if (!clientPort || !bridgePort) return false;
    try {
        if (!isDescendantOf(pid, process.pid) || !isWalletMcpProcess(pid)) return false;
        const registration = tcpSocketInode(clientPort, bridgePort, "01");
        const listener = tcpSocketInode(port, 0, "0A");
        return Boolean(
            registration && listener && processOwnsSocket(pid, registration) && processOwnsSocket(pid, listener),
        );
    } catch {
        return false;
    }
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
