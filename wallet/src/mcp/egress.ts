/**
 * Redacted egress log for the wallet MCP process.
 *
 * The wallet server runs as a separate process from the Pi host, so it cannot
 * call the host's audit buffers directly. It appends one JSON line per
 * outbound call and the host's `egress/tail.ts` reads the new lines.
 *
 * Disabled when `EGRESS_ENABLED=0` or no file is configured. Writes are
 * best-effort: a failure must never affect a payment.
 */

import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";

const ENABLED = process.env.EGRESS_ENABLED !== "0";
const FILE = process.env.WALLET_EGRESS_FILE ?? process.env.EGRESS_LOG_FILE;
const RESOLVED = FILE ? resolve(FILE) : undefined;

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

export function recordWalletEgress(event: WalletEgressEvent): void {
  if (!ENABLED || !RESOLVED) return;
  try {
    if (!directoryReady) {
      mkdirSync(dirname(RESOLVED), { recursive: true });
      directoryReady = true;
    }
    appendFileSync(RESOLVED, `${JSON.stringify({ seq: seq++, ...event })}\n`, "utf8");
  } catch {
    // Best effort.
  }
}

export function nowIso(): string {
  return new Date().toISOString();
}
