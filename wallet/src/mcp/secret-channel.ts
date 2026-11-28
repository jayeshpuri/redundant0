/**
 * The wallet server's side of the password prompt.
 *
 * The MCP server owns the vault but cannot draw on Pi's TUI, so it asks Pi to
 * draw a masked prompt and hand back what the user typed. The channel is
 * deliberately narrow:
 *
 *  - A unix domain socket (named pipe on Windows) in the wallet directory,
 *    mode 0600. There is no TCP port, so nothing is reachable from the
 *    network and nothing shows up in `/proc/net/tcp` for other users to find.
 *  - Only `unlock` crosses it. Setup secrets (new password, recovery phrase,
 *    private key) are typed in Pi's own `/wallets` flow and never leave the
 *    Pi process.
 *  - Every request must quote a one-time id that Pi itself issued when it
 *    showed the approval card the user just allowed. A process that did not
 *    go through a visible, user-approved card has no valid id, so it cannot
 *    make Pi ask for the password at all.
 *  - One request per connection, a short timeout, and the secret is used for
 *    one signature and dropped.
 *
 * Honest limit: a process running as the same user can read the socket (0600
 * is a same-UID gate, and Node cannot check SO_PEERCRED without a native
 * dependency). The id-must-match-a-shown-approval rule, not the file mode, is
 * what stops such a process from harvesting the password.
 */
import { existsSync } from "node:fs";
import { connect } from "node:net";
import { dirname, join } from "node:path";

import { approvalBridgeFile } from "../bridge.ts";

import type {
  SecretPrompt,
  SecretPromptRequest,
  SecretPromptResult,
} from "../vault/prompt.ts";

export const SECRET_CHANNEL_VERSION = 1;

/** Where Pi listens. Windows has no unix sockets: use a named pipe. */
export function secretSocketPath(env: NodeJS.ProcessEnv = process.env): string {
  if (env.WALLET_SECRET_SOCKET) return env.WALLET_SECRET_SOCKET;
  if (process.platform === "win32") {
    return `\\\\.\\pipe\\pi-wallet-secret-${process.env.USERNAME ?? "user"}`;
  }
  // Next to approval.json, so whatever isolates the approval bridge (tests,
  // a second wallet directory) isolates the password socket too.
  return join(dirname(approvalBridgeFile(env)), "secret.sock");
}

export interface SecretWireRequest {
  v: number;
  purpose: "unlock";
  requestId: string;
  title: string;
  lines: string[];
  timeoutMs: number;
}

export interface SecretWireResponse {
  ok: boolean;
  secret?: string;
  reason?: "cancelled" | "timeout" | "unknown_request" | "unavailable";
  detail?: string;
}

/** Cap the response so a broken peer cannot grow the buffer without bound. */
const MAX_RESPONSE = 64 * 1024;

export function requestSecretOverChannel(
  request: SecretWireRequest,
  socketPath = secretSocketPath(),
): Promise<SecretWireResponse> {
  return new Promise((resolve) => {
    const socket = connect(socketPath);
    let buffer = "";
    let settled = false;

    const finish = (response: SecretWireResponse) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(response);
    };

    // Give the human the prompt's own timeout plus a little slack, then give up.
    const timer = setTimeout(() => finish({ ok: false, reason: "timeout" }), request.timeoutMs + 5_000);

    socket.setEncoding("utf8");
    socket.on("error", (error) =>
      finish({
        ok: false,
        reason: "unavailable",
        detail: `the Pi password prompt is not reachable: ${error.message}`,
      }),
    );
    socket.on("connect", () => {
      socket.write(`${JSON.stringify(request)}\n`);
    });
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      if (buffer.length > MAX_RESPONSE) {
        finish({ ok: false, reason: "unavailable", detail: "the prompt sent too much data" });
        return;
      }
      const line = buffer.indexOf("\n");
      if (line === -1) return;
      try {
        const parsed = JSON.parse(buffer.slice(0, line)) as SecretWireResponse;
        if (typeof parsed.ok !== "boolean") throw new Error("no decision");
        finish(parsed);
      } catch {
        finish({ ok: false, reason: "unavailable", detail: "the prompt sent an invalid reply" });
      }
    });
    socket.on("close", () => finish({ ok: false, reason: "unavailable", detail: "the prompt closed without answering" }));
  });
}

/**
 * The Pi-TUI channel as a `SecretPrompt`. `available()` is optimistic: the
 * socket may exist but Pi may have gone away, which surfaces as `unavailable`
 * from `ask` and lets the caller fall back to a terminal prompt.
 */
export class PiSecretPrompt implements SecretPrompt {
  readonly name = "pi-tui";
  private readonly socketPath: string;

  constructor(socketPath = secretSocketPath()) {
    this.socketPath = socketPath;
  }

  available(): boolean {
    if (process.platform === "win32") return true;
    // Cheap existence check; the connect attempt is the real test.
    return existsSync(this.socketPath);
  }

  async ask(request: SecretPromptRequest): Promise<SecretPromptResult> {
    if (request.purpose !== "unlock") {
      // Setup secrets are never carried over the socket.
      return {
        ok: false,
        reason: "unavailable",
        detail: "only an unlock password can be requested through Pi; run the pi-wallet command for setup",
      };
    }
    const response = await requestSecretOverChannel(
      {
        v: SECRET_CHANNEL_VERSION,
        purpose: "unlock",
        requestId: request.requestId,
        title: request.title,
        lines: request.lines,
        timeoutMs: request.timeoutMs,
      },
      this.socketPath,
    );
    if (!response.ok || response.secret === undefined) {
      return {
        ok: false,
        reason:
          response.reason === "timeout"
            ? "timeout"
            : response.reason === "cancelled"
              ? "cancelled"
              : "unavailable",
        detail: response.detail,
      };
    }
    return { ok: true, secret: response.secret };
  }
}
