/**
 * Wallet password rules, following Railway Wallet's `validatePassword`
 * (desktop/src/services/security/password-service.tsx): 8-250 characters, and
 * either mixed character classes or at least 10 characters that are not all
 * the same symbol.
 *
 * "Password" here always means the local secret that unlocks the encrypted
 * vault on this device. It is never the recovery phrase, and it is never
 * accepted as a payment approval on its own.
 */
export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_LENGTH = 250;

/** Mixed case or a digit/symbol alongside a lowercase letter. */
const MIXED_CLASSES = /^(?=.*[a-z])(?=.*[A-Z\d\W]).{8,}$/;
/** 10+ characters that are not merely one repeated character. */
const LONG_AND_VARIED = /^(?:(.)(?!\1+$)){10,}$/;

export interface PasswordVerdict {
  ok: boolean;
  /** Safe to show a human; never contains the password itself. */
  reason?: string;
}

export function checkPassword(password: string): PasswordVerdict {
  if (password.length < MIN_PASSWORD_LENGTH) {
    return { ok: false, reason: `The wallet password must be at least ${MIN_PASSWORD_LENGTH} characters.` };
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    return { ok: false, reason: `The wallet password must be at most ${MAX_PASSWORD_LENGTH} characters.` };
  }
  if (MIXED_CLASSES.test(password) || LONG_AND_VARIED.test(password)) return { ok: true };
  return {
    ok: false,
    reason:
      "Use either mixed character types (lower case plus upper case, a digit or a symbol) " +
      "or at least 10 varied characters.",
  };
}

export function assertPassword(password: string): void {
  const verdict = checkPassword(password);
  if (!verdict.ok) throw new PasswordRejected(verdict.reason ?? "The wallet password is too weak.");
}

export class PasswordRejected extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PasswordRejected";
  }
}

/**
 * NFKC, so the same typed password matches whatever the terminal, the TUI or
 * an IME produced. Nothing else is trimmed: a leading or trailing space is
 * part of the password the user chose.
 */
export function normalizePassword(password: string): string {
  return password.normalize("NFKC");
}
