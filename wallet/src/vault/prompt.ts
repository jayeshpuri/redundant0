/**
 * The trusted secret-prompt channel.
 *
 * Whatever owns the vault has to get the password from the human without it
 * passing through chat, a model, an MCP tool argument, a command-line
 * argument, an environment variable or an unmasked input field. This module
 * is the one interface every surface uses; the implementations live next to
 * the surface that can actually draw a masked prompt:
 *
 *   - `tty.ts`        a controlling terminal (the `pi-wallet` CLI)
 *   - `../mcp/secret-channel.ts`  the wallet MCP server asking Pi's TUI over a
 *                     peer-verified local socket
 *   - `./testing.ts`  an in-process provider, test capability profile only
 *
 * Rules every implementation must keep:
 *   - the input is masked and never echoed;
 *   - the request id is single use and tied to the approval it unlocks;
 *   - it times out and can be cancelled, and both fail closed;
 *   - the secret is never logged, serialized to disk, put in an audit record,
 *     interpolated into an error message, or returned to a caller that only
 *     needed a signature.
 */
export type SecretPurpose =
  /** Unlock to sign one approved payload. */
  | "unlock"
  /** Choose the password for a brand new vault (asked twice). */
  | "create"
  /** Confirm the current password before a sensitive change. */
  | "confirm"
  /** Choose a new password during a change (asked twice). */
  | "change"
  /** Paste a recovery phrase to restore. */
  | "recovery_phrase"
  /** Paste a private key to import. */
  | "private_key";

export interface SecretPromptRequest {
  purpose: SecretPurpose;
  /** One-time id. For `unlock` it is the approved request's id. */
  requestId: string;
  /** Short prompt title, e.g. "Password to sign this payment". */
  title: string;
  /**
   * The facts the user needs to connect this prompt to the action they just
   * approved: account, network, amount, recipient. Never secret.
   */
  lines: string[];
  timeoutMs: number;
  /** Ask twice and require a match (new passwords). */
  confirm?: boolean;
  /** Validate before returning; the reason is shown and the prompt repeats. */
  validate?: (value: string) => { ok: boolean; reason?: string };
}

export type SecretPromptFailure =
  | "cancelled"
  | "timeout"
  | "unavailable"
  | "mismatch"
  | "rejected";

export interface SecretPromptResult {
  ok: boolean;
  /** Present only when ok. Callers must drop their reference immediately. */
  secret?: string;
  reason?: SecretPromptFailure;
  /** Safe to show and to audit. Never contains any part of the secret. */
  detail?: string;
}

export interface SecretPrompt {
  /** For diagnostics, e.g. "tty", "pi-tui", "test". Never includes secrets. */
  readonly name: string;
  /** True when this channel can actually reach the human right now. */
  available(): boolean;
  ask(request: SecretPromptRequest): Promise<SecretPromptResult>;
}

let active: SecretPrompt | undefined;

export function setSecretPrompt(prompt: SecretPrompt | undefined): void {
  active = prompt;
}

export function secretPrompt(): SecretPrompt | undefined {
  return active;
}

export class NoSecretPromptError extends Error {
  constructor() {
    super(
      "No trusted way to ask for the wallet password is available here. " +
        "Run the equivalent `pi-wallet` command in a terminal, or start Pi so the wallet can open a masked prompt.",
    );
    this.name = "NoSecretPromptError";
  }
}

export class SecretPromptFailed extends Error {
  readonly reason: SecretPromptFailure;

  constructor(reason: SecretPromptFailure, detail?: string) {
    super(
      reason === "timeout"
        ? "The password prompt timed out; nothing was signed."
        : reason === "cancelled"
          ? "Password entry was cancelled; nothing was signed."
          : reason === "mismatch"
            ? "The two entries did not match; nothing was changed."
            : (detail ?? "Password entry failed; nothing was signed."),
    );
    this.name = "SecretPromptFailed";
    this.reason = reason;
  }
}

/** Ask through the active channel, or fail closed. */
export async function askSecretPrompt(request: SecretPromptRequest): Promise<string> {
  const prompt = active;
  if (!prompt || !prompt.available()) throw new NoSecretPromptError();
  const result = await prompt.ask(request);
  if (!result.ok || result.secret === undefined) {
    throw new SecretPromptFailed(result.reason ?? "unavailable", result.detail);
  }
  return result.secret;
}
