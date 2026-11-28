/**
 * Failed-password lockout, with Railway Wallet's escalating schedule
 * (desktop/src/react-shared/src/hooks/security/usePinLockout.tsx):
 *
 *   attempts 1-2  no delay
 *   attempt  3    1 minute
 *   attempt  4    10 minutes
 *   attempt  5    1 hour
 *   attempt  6    4 hours
 *   attempt  7+   72 hours
 *
 * The counter lives in `<walletDir>/lockout.json` (0600, no secrets) so a
 * process restart cannot reset it: an attacker who can respawn the wallet
 * must still wait. A correct password clears it.
 *
 * This bounds online guessing only. An attacker holding a copy of vault.json
 * is limited by scrypt, not by this file.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export interface LockoutState {
  failedAttempts: number;
  /** When the current penalty started, epoch ms. */
  since: number;
}

const EMPTY: LockoutState = { failedAttempts: 0, since: 0 };

export function lockoutPath(walletDir: string, env: NodeJS.ProcessEnv = process.env): string {
  return env.WALLET_LOCKOUT_FILE ?? join(walletDir, "lockout.json");
}

export function penaltyMs(failedAttempts: number): number {
  if (failedAttempts <= 2) return 0;
  if (failedAttempts === 3) return 60_000;
  if (failedAttempts === 4) return 10 * 60_000;
  if (failedAttempts === 5) return 60 * 60_000;
  if (failedAttempts === 6) return 4 * 60 * 60_000;
  return 72 * 60 * 60_000;
}

export function readLockout(path: string): LockoutState {
  if (!existsSync(path)) return { ...EMPTY };
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<LockoutState>;
    const failedAttempts = Number(parsed.failedAttempts);
    const since = Number(parsed.since);
    if (!Number.isFinite(failedAttempts) || failedAttempts < 0) return { ...EMPTY };
    return {
      failedAttempts: Math.min(Math.floor(failedAttempts), 1_000),
      since: Number.isFinite(since) && since > 0 ? since : 0,
    };
  } catch {
    // An unreadable counter must not be a way to clear the penalty, but it
    // must not brick the wallet either: treat it as one failed attempt.
    return { failedAttempts: 1, since: Date.now() };
  }
}

function writeLockout(path: string, state: LockoutState): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(state)}\n`, { mode: 0o600 });
  renameSync(temp, path);
}

/** Milliseconds still to wait, or 0 when a password attempt is allowed now. */
export function remainingLockoutMs(path: string, now = Date.now()): number {
  const state = readLockout(path);
  if (state.failedAttempts === 0) return 0;
  const remaining = state.since + penaltyMs(state.failedAttempts) - now;
  return remaining > 0 ? remaining : 0;
}

export function recordFailure(path: string, now = Date.now()): LockoutState {
  const state = readLockout(path);
  const next: LockoutState = { failedAttempts: state.failedAttempts + 1, since: now };
  writeLockout(path, next);
  return next;
}

export function clearLockout(path: string): void {
  writeLockout(path, { ...EMPTY });
}

export function describeWait(ms: number): string {
  if (ms <= 0) return "now";
  const seconds = Math.ceil(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.ceil(minutes / 60);
  return `${hours}h`;
}
