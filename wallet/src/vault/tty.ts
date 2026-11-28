/**
 * The terminal secret prompt: raw mode, no echo, one asterisk per character.
 *
 * This is the channel the `pi-wallet` CLI uses, and the fallback the MCP
 * server spawns when Pi cannot draw a masked prompt. It needs a controlling
 * TTY on both stdin and stdout; without one it reports `unavailable` rather
 * than reading a secret from a pipe, because a pipe is exactly how a secret
 * ends up in a script, a log or an argument list.
 */
import { stdin, stdout } from "node:process";

import type { SecretPrompt, SecretPromptRequest, SecretPromptResult } from "./prompt.ts";

export function ttyAvailable(): boolean {
  return Boolean(stdin.isTTY && stdout.isTTY);
}

export class HiddenInputUnavailable extends Error {
  constructor() {
    super("Reading a secret needs an interactive terminal.");
    this.name = "HiddenInputUnavailable";
  }
}

export interface HiddenLineOptions {
  timeoutMs?: number;
  /** "*" by default; pass "" to show nothing at all. */
  echo?: string;
}

/**
 * Read one line without echoing it. Ctrl-C / Ctrl-D cancel, backspace works,
 * and the raw mode is always restored.
 */
export function readHiddenLine(
  question: string,
  options: HiddenLineOptions = {},
): Promise<string> {
  if (!ttyAvailable()) return Promise.reject(new HiddenInputUnavailable());
  const echo = options.echo ?? "*";
  return new Promise<string>((resolve, reject) => {
    let value = "";
    let settled = false;
    let timer: NodeJS.Timeout | undefined;

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      stdin.off("data", onData);
      stdin.off("end", onEnd);
      try {
        stdin.setRawMode(false);
      } catch {
        // The terminal went away; nothing left to restore.
      }
      stdin.pause();
      fn();
    };

    const onData = (chunk: string) => {
      for (const char of chunk) {
        if (char === "\r" || char === "\n") {
          finish(() => {
            stdout.write("\n");
            resolve(value);
          });
          return;
        }
        if (char === "\u0003" || char === "\u0004" || char === "\u001b") {
          finish(() => {
            stdout.write("\n");
            reject(new SecretCancelled());
          });
          return;
        }
        if (char === "\u007f" || char === "\b") {
          if (value) {
            value = value.slice(0, -1);
            if (echo) stdout.write("\b \b");
          }
          continue;
        }
        if (char >= " ") {
          value += char;
          if (echo) stdout.write(echo);
        }
      }
    };

    const onEnd = () => finish(() => reject(new SecretCancelled()));

    stdout.write(question);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    stdin.on("data", onData);
    stdin.once("end", onEnd);
    if (options.timeoutMs && options.timeoutMs > 0) {
      timer = setTimeout(() => {
        finish(() => {
          stdout.write("\n");
          reject(new SecretTimedOut());
        });
      }, options.timeoutMs);
      timer.unref?.();
    }
  });
}

export class SecretCancelled extends Error {
  constructor() {
    super("Cancelled.");
    this.name = "SecretCancelled";
  }
}

export class SecretTimedOut extends Error {
  constructor() {
    super("Timed out.");
    this.name = "SecretTimedOut";
  }
}

const PROMPTS: Record<SecretPromptRequest["purpose"], string> = {
  unlock: "Wallet password",
  create: "New wallet password",
  confirm: "Current wallet password",
  change: "New wallet password",
  recovery_phrase: "Recovery phrase",
  private_key: "Private key",
};

/** The masked terminal channel. */
export class TtySecretPrompt implements SecretPrompt {
  readonly name = "tty";

  available(): boolean {
    return ttyAvailable();
  }

  async ask(request: SecretPromptRequest): Promise<SecretPromptResult> {
    if (!this.available()) {
      return { ok: false, reason: "unavailable", detail: "no controlling terminal" };
    }
    const label = PROMPTS[request.purpose];
    for (const line of [request.title, ...request.lines]) {
      if (line) stdout.write(`${line}\n`);
    }
    // Attempts are bounded: a prompt that loops forever is a prompt an agent
    // can use to keep a human typing.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      let first: string;
      try {
        first = await readHiddenLine(`${label} (input hidden): `, {
          timeoutMs: request.timeoutMs,
        });
      } catch (error) {
        return failure(error);
      }
      const verdict = request.validate?.(first) ?? { ok: true };
      if (!verdict.ok) {
        stdout.write(`${verdict.reason ?? "That value is not acceptable."}\n`);
        continue;
      }
      if (!request.confirm) return { ok: true, secret: first };
      let again: string;
      try {
        again = await readHiddenLine("Again: ", { timeoutMs: request.timeoutMs });
      } catch (error) {
        return failure(error);
      }
      if (again === first) return { ok: true, secret: first };
      stdout.write("The two entries did not match.\n");
    }
    return { ok: false, reason: "rejected", detail: "too many invalid entries" };
  }
}

function failure(error: unknown): SecretPromptResult {
  if (error instanceof SecretTimedOut) return { ok: false, reason: "timeout" };
  if (error instanceof SecretCancelled) return { ok: false, reason: "cancelled" };
  if (error instanceof HiddenInputUnavailable) {
    return { ok: false, reason: "unavailable", detail: error.message };
  }
  // Never interpolate what was typed.
  return { ok: false, reason: "unavailable", detail: "the terminal could not read the secret" };
}
