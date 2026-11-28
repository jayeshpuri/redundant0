/**
 * Pi's side of the password prompt channel.
 *
 * The wallet MCP server connects to a unix socket (named pipe on Windows) in
 * the wallet directory and asks for the password that unlocks one signature.
 * Two rules make this safe enough to carry a secret:
 *
 *  1. The socket is created 0600 inside a 0700 directory, so only this user
 *     can open it at all.
 *  2. The request must quote a one-time id that THIS Pi issued when it showed
 *     the approval card the user allowed, moments earlier. Ids are single
 *     use, expire quickly, and are only ever minted by an approval the user
 *     actually saw and accepted. A process that never went through a visible
 *     approval has no usable id, so it cannot make Pi ask for the password.
 *
 * The secret goes from the masked component straight back down the socket. It
 * is never logged, notified, written to disk, or added to an audit record.
 */
import { chmodSync, mkdirSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { dirname } from "node:path";

import { secretSocketPath, SECRET_CHANNEL_VERSION, type SecretWireResponse } from "./src/mcp/secret-channel.ts";
import { askMaskedSecret, type MaskedPromptCtx } from "./secret-prompt-ui.ts";

/** How long an approved id stays usable. Long enough to type, short enough to be useless later. */
export const APPROVED_ID_TTL_MS = 120_000;
const MAX_REQUEST_BYTES = 8 * 1024;

export interface ApprovedId {
  /** What the user approved, echoed in the prompt so it is recognisable. */
  summary: string;
  lines: string[];
  expiresAt: number;
}

/**
 * The ids of approvals this Pi has shown and the user has allowed. Single
 * use: consuming an id removes it, so a replayed request finds nothing.
 */
export class ApprovedIdRegistry {
  private readonly ids = new Map<string, ApprovedId>();
  private readonly ttlMs: number;

  constructor(ttlMs = APPROVED_ID_TTL_MS) {
    this.ttlMs = ttlMs;
  }

  remember(id: string, summary: string, lines: string[] = [], now = Date.now()): void {
    if (!validId(id)) return;
    this.prune(now);
    if (this.ids.size > 64) this.ids.clear();
    this.ids.set(id, { summary, lines, expiresAt: now + this.ttlMs });
  }

  consume(id: string, now = Date.now()): ApprovedId | undefined {
    this.prune(now);
    const found = this.ids.get(id);
    if (!found) return undefined;
    this.ids.delete(id);
    return found;
  }

  private prune(now: number): void {
    for (const [id, entry] of this.ids) {
      if (entry.expiresAt <= now) this.ids.delete(id);
    }
  }
}

function validId(id: unknown): id is string {
  return typeof id === "string" && /^[0-9a-f]{16,64}$/.test(id);
}

function printable(value: unknown, max: number): string {
  return typeof value === "string" ? value.replace(/[\x00-\x1f\x7f]/g, " ").slice(0, max) : "";
}

export interface SecretBridgeOptions {
  registry: ApprovedIdRegistry;
  /** The live Pi UI context, or undefined when there is no TUI to draw on. */
  ctx: () => MaskedPromptCtx | undefined;
  socketPath?: string;
  /** Diagnostics only; never receives a secret. */
  log?: (line: string) => void;
}

export interface SecretBridge {
  readonly socketPath: string;
  close(): void;
}

export function startSecretBridge(options: SecretBridgeOptions): Promise<SecretBridge> {
  const socketPath = options.socketPath ?? secretSocketPath();
  const log = options.log ?? (() => {});

  if (process.platform !== "win32") {
    mkdirSync(dirname(socketPath), { recursive: true, mode: 0o700 });
    // A stale socket from a crashed Pi would make listen() fail.
    rmSync(socketPath, { force: true });
  }

  const server: Server = createServer((socket) => {
    void serve(socket, options, log);
  });

  return new Promise<SecretBridge>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, () => {
      if (process.platform !== "win32") {
        try {
          chmodSync(socketPath, 0o600);
        } catch {
          // If the mode cannot be tightened, the approved-id rule still applies.
        }
      }
      resolve({
        socketPath,
        close: () => {
          server.close();
          if (process.platform !== "win32") rmSync(socketPath, { force: true });
        },
      });
    });
  });
}

async function serve(
  socket: Socket,
  options: SecretBridgeOptions,
  log: (line: string) => void,
): Promise<void> {
  socket.setEncoding("utf8");
  const reply = (response: SecretWireResponse) => {
    try {
      socket.end(`${JSON.stringify(response)}\n`);
    } catch {
      // The peer went away mid-answer; nothing to clean up but the secret,
      // which only ever existed in the closure below.
    }
  };

  const line = await readLine(socket).catch(() => undefined);
  if (line === undefined) {
    socket.destroy();
    return;
  }

  let request: { v?: unknown; purpose?: unknown; requestId?: unknown; title?: unknown; lines?: unknown; timeoutMs?: unknown };
  try {
    request = JSON.parse(line) as typeof request;
  } catch {
    return reply({ ok: false, reason: "unavailable", detail: "invalid request" });
  }

  if (request.v !== SECRET_CHANNEL_VERSION || request.purpose !== "unlock" || !validId(request.requestId)) {
    return reply({ ok: false, reason: "unavailable", detail: "unsupported request" });
  }

  const approved = options.registry.consume(request.requestId);
  if (!approved) {
    // The common cause is an expired approval. The other cause is a process
    // asking for a password nobody approved, which must look identical.
    log("[pi-wallet] a password prompt was requested for an approval this session did not show (or it expired); refused");
    return reply({ ok: false, reason: "unknown_request", detail: "no matching approval" });
  }

  const ctx = options.ctx();
  if (!ctx) return reply({ ok: false, reason: "unavailable", detail: "no interactive Pi session" });

  const timeoutMs = Math.min(Math.max(Number(request.timeoutMs) || 120_000, 10_000), 300_000);
  const lines = Array.isArray(request.lines)
    ? request.lines.slice(0, 12).map((entry) => printable(entry, 200)).filter(Boolean)
    : [];

  const outcome = await askMaskedSecret(ctx, {
    title: printable(request.title, 120) || "Wallet password",
    lines: lines.length ? lines : approved.lines,
    timeoutMs,
  }).catch(() => ({ ok: false as const, reason: "unavailable" as const }));

  if (!outcome.ok) {
    return reply({
      ok: false,
      reason:
        outcome.reason === "timeout" ? "timeout" : outcome.reason === "cancelled" ? "cancelled" : "unavailable",
    });
  }
  reply({ ok: true, secret: outcome.secret });
}

function readLine(socket: Socket): Promise<string> {
  return new Promise((resolve, reject) => {
    let buffer = "";
    const onData = (chunk: string) => {
      buffer += chunk;
      if (buffer.length > MAX_REQUEST_BYTES) {
        cleanup();
        reject(new Error("request too large"));
        return;
      }
      const at = buffer.indexOf("\n");
      if (at === -1) return;
      cleanup();
      resolve(buffer.slice(0, at));
    };
    const onEnd = () => {
      cleanup();
      reject(new Error("closed before a request arrived"));
    };
    const cleanup = () => {
      socket.off("data", onData);
      socket.off("end", onEnd);
      socket.off("error", onEnd);
      clearTimeout(timer);
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error("no request within the handshake window"));
    }, 5_000);
    timer.unref?.();
    socket.on("data", onData);
    socket.once("end", onEnd);
    socket.once("error", onEnd);
  });
}
