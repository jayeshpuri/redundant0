/**
 * Redacted, hash-chained egress log for the wallet MCP process.
 *
 * The wallet server runs as a separate process from the Pi host, so it cannot
 * call the host's audit buffers directly. It appends one JSON line per
 * outbound call and the host's `packages/audit/tail.ts` reads the new lines.
 *
 * Every line carries `prev` (the previous line's hash) and `hash`
 * (SHA-256 over `prev` + the line's other fields, canonical JSON), so a
 * deleted, reordered or edited line breaks the chain: `verifyEgressChain`
 * finds the first broken line. The chain is re-seeded from the file's last
 * line before each append, so restarts and a second wallet process (the CLI)
 * keep extending one chain.
 *
 * Disabled when `EGRESS_ENABLED=0` or no file is configured. Writes are
 * best-effort: a failure must never affect a payment.
 */

import { createHash } from "node:crypto";
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";

const ENABLED = process.env.EGRESS_ENABLED !== "0";
const FILE = process.env.WALLET_EGRESS_FILE ?? process.env.EGRESS_LOG_FILE;
const RESOLVED = FILE ? resolve(FILE) : undefined;

/** First `prev` of a fresh log. */
export const EGRESS_GENESIS = "0".repeat(64);

let seq = Date.now() * 1000;
let directoryReady = false;

export interface WalletEgressEvent {
    ts: string;
    dest: string;
    purpose: string;
    bytes?: number;
    status?: string;
    detail?: string;
}

/** Host only: strip credentials, path, and query from a URL. */
export function describeHost(url: string): string {
    try {
        return new URL(url).host;
    } catch {
        return "rpc";
    }
}

/** JSON with sorted keys, so the hash does not depend on key order. */
function canonical(value: unknown): string {
    if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
    if (value && typeof value === "object") {
        const entries = Object.entries(value as Record<string, unknown>)
            .filter(([, v]) => v !== undefined)
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
        return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
    }
    return JSON.stringify(value);
}

/** The hash a line must carry: SHA-256(prev + canonical(fields without hash)). */
export function egressLineHash(row: Record<string, unknown>): string {
    const { hash: _hash, ...rest } = row;
    return createHash("sha256")
        .update(`${String(rest.prev ?? "")}\n${canonical(rest)}`)
        .digest("hex");
}

/** Hash of the file's last complete line, or genesis for a new/empty/unchained file. */
function lastHash(file: string): string {
    if (!existsSync(file)) return EGRESS_GENESIS;
    try {
        const size = statSync(file).size;
        if (size === 0) return EGRESS_GENESIS;
        const length = Math.min(size, 16_384);
        const buffer = Buffer.alloc(length);
        const fd = openSync(file, "r");
        try {
            readSync(fd, buffer, 0, length, size - length);
        } finally {
            closeSync(fd);
        }
        const lines = buffer
            .toString("utf8")
            .split("\n")
            .filter((line) => line.trim());
        const last = lines.at(-1);
        if (!last) return EGRESS_GENESIS;
        const parsed = JSON.parse(last) as { hash?: unknown };
        return typeof parsed.hash === "string" && /^[0-9a-f]{64}$/.test(parsed.hash) ? parsed.hash : EGRESS_GENESIS;
    } catch {
        return EGRESS_GENESIS;
    }
}

/** Build the chained line for `event` after a line hashed `prev`. Exported for tests. */
export function chainedLine(event: WalletEgressEvent & { seq: number }, prev: string): string {
    const row: Record<string, unknown> = { ...event, prev };
    row.hash = egressLineHash(row);
    return JSON.stringify(row);
}

export function recordWalletEgress(event: WalletEgressEvent): void {
    if (!ENABLED || !RESOLVED) return;
    try {
        if (!directoryReady) {
            mkdirSync(dirname(RESOLVED), { recursive: true });
            directoryReady = true;
        }
        appendFileSync(RESOLVED, `${chainedLine({ seq: seq++, ...event }, lastHash(RESOLVED))}\n`, "utf8");
    } catch {
        // Best effort.
    }
}

export interface EgressChainReport {
    ok: boolean;
    lines: number;
    /** 1-based line number of the first broken line. */
    brokenAt?: number;
    reason?: string;
}

/**
 * Check every line's hash and its link to the line before. Lines written
 * before the chain existed (no `hash`) are only allowed before the first
 * chained line.
 */
export function verifyEgressChain(text: string): EgressChainReport {
    const lines = text.split("\n").filter((line) => line.trim());
    let prev: string | undefined;
    for (let i = 0; i < lines.length; i++) {
        let row: Record<string, unknown>;
        try {
            row = JSON.parse(lines[i]!) as Record<string, unknown>;
        } catch {
            return { ok: false, lines: lines.length, brokenAt: i + 1, reason: "not JSON" };
        }
        if (typeof row.hash !== "string") {
            if (prev === undefined) continue; // legacy, pre-chain line
            return {
                ok: false,
                lines: lines.length,
                brokenAt: i + 1,
                reason: "unchained line after the chain started",
            };
        }
        if (prev !== undefined && row.prev !== prev) {
            return { ok: false, lines: lines.length, brokenAt: i + 1, reason: "prev does not match the line before" };
        }
        if (egressLineHash(row) !== row.hash) {
            return { ok: false, lines: lines.length, brokenAt: i + 1, reason: "hash does not match the line" };
        }
        prev = row.hash;
    }
    return { ok: true, lines: lines.length };
}

export function verifyEgressFile(file: string): EgressChainReport {
    return verifyEgressChain(existsSync(file) ? readFileSync(file, "utf8") : "");
}

export function nowIso(): string {
    return new Date().toISOString();
}
