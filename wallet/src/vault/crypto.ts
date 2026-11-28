/**
 * Vault cryptography: one password, one salt, three domain-separated subkeys.
 *
 * Railway Wallet derives two PBKDF2 values from the same password and salt -
 * one handed to the Railgun SDK as its database encryption key, one stored as
 * a verifier (desktop/src/services/security/password-service.tsx). re0 keeps
 * that shape but derives a single scrypt master and splits it with HKDF, so
 * the key that encrypts the vault, the key handed to the Railgun engine, and
 * the value written to disk as a verifier are cryptographically independent.
 *
 *   password --scrypt(salt, N, r, p)--> master (32 bytes)
 *     HKDF(master, "vault")    -> AES-256-GCM key for vault.json
 *     HKDF(master, "railgun")  -> encryption key handed to the Railgun SDK
 *     HKDF(master, "verifier") -> HMAC key; its MAC of a constant is persisted
 *
 * Only the salt, the KDF parameters and the verifier are written in the clear.
 * None of them reveals anything about the keys.
 */
import { createHmac, hkdfSync, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { createCipheriv, createDecipheriv } from "node:crypto";

import { normalizePassword } from "./password.ts";

export interface KdfParams {
  name: "scrypt";
  /** scrypt cost. 2^17 by default: a stolen vault file is attacked offline. */
  N: number;
  r: number;
  p: number;
  /** Hex, 16 bytes. */
  salt: string;
}

export const VERIFIER_LABEL = "pi-wallet-vault-verifier/v1";

/**
 * Default scrypt cost. 2^17/8/1 needs ~128 MB and roughly a second, which is
 * the right trade for a secret the user types per signature: slow enough to
 * make an offline guess expensive, fast enough not to stall an approval.
 * `WALLET_VAULT_SCRYPT_N` lowers it for tests only.
 */
export function defaultKdf(env: NodeJS.ProcessEnv = process.env): KdfParams {
  const n = Number(env.WALLET_VAULT_SCRYPT_N ?? 131_072);
  if (!Number.isInteger(n) || n < 1_024 || (n & (n - 1)) !== 0) {
    throw new Error("WALLET_VAULT_SCRYPT_N must be a power of two of at least 1024");
  }
  return { name: "scrypt", N: n, r: 8, p: 1, salt: randomBytes(16).toString("hex") };
}

export function validKdf(value: unknown): value is KdfParams {
  if (!value || typeof value !== "object") return false;
  const kdf = value as Partial<KdfParams>;
  return (
    kdf.name === "scrypt" &&
    Number.isInteger(kdf.N) &&
    (kdf.N as number) >= 1_024 &&
    Number.isInteger(kdf.r) &&
    (kdf.r as number) > 0 &&
    Number.isInteger(kdf.p) &&
    (kdf.p as number) > 0 &&
    typeof kdf.salt === "string" &&
    /^[0-9a-f]{32}$/.test(kdf.salt)
  );
}

/**
 * The three subkeys. Buffers, so the caller can wipe them; call `wipe()` as
 * soon as the operation that needed them is finished.
 */
export interface VaultKeys {
  vault: Buffer;
  railgun: Buffer;
  verifier: Buffer;
}

export function deriveKeys(password: string, kdf: KdfParams): VaultKeys {
  const master = scryptSync(normalizePassword(password), Buffer.from(kdf.salt, "hex"), 32, {
    N: kdf.N,
    r: kdf.r,
    p: kdf.p,
    // scrypt needs 128 * N * r bytes; give it headroom or Node refuses.
    maxmem: 256 * kdf.N * kdf.r + 64 * 1024 * 1024,
  });
  try {
    return {
      vault: subkey(master, "vault"),
      railgun: subkey(master, "railgun"),
      verifier: subkey(master, "verifier"),
    };
  } finally {
    master.fill(0);
  }
}

function subkey(master: Buffer, label: string): Buffer {
  return Buffer.from(hkdfSync("sha256", master, Buffer.alloc(0), `pi-wallet-vault/${label}`, 32));
}

export function wipe(...keys: Array<VaultKeys | Buffer | undefined>): void {
  for (const key of keys) {
    if (!key) continue;
    if (Buffer.isBuffer(key)) {
      key.fill(0);
      continue;
    }
    key.vault.fill(0);
    key.railgun.fill(0);
    key.verifier.fill(0);
  }
}

export function verifierFor(keys: VaultKeys): string {
  return createHmac("sha256", keys.verifier).update(VERIFIER_LABEL).digest("hex");
}

/** Constant-time check of a candidate password against the stored verifier. */
export function verifierMatches(keys: VaultKeys, stored: string): boolean {
  if (!/^[0-9a-f]{64}$/.test(stored)) return false;
  const expected = Buffer.from(verifierFor(keys), "hex");
  const actual = Buffer.from(stored, "hex");
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export interface SealedBox {
  cipher: "aes-256-gcm";
  iv: string;
  ciphertext: string;
  tag: string;
}

/**
 * AES-256-GCM with the vault header as additional authenticated data, so the
 * KDF parameters and the version cannot be downgraded without invalidating
 * the ciphertext.
 */
export function seal(key: Buffer, plaintext: string, aad: string): SealedBox {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(aad, "utf8"));
  const body = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return {
    cipher: "aes-256-gcm",
    iv: iv.toString("hex"),
    ciphertext: body.toString("base64"),
    tag: cipher.getAuthTag().toString("hex"),
  };
}

export class VaultCipherError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VaultCipherError";
  }
}

export function open(key: Buffer, box: SealedBox, aad: string): string {
  if (box.cipher !== "aes-256-gcm") throw new VaultCipherError(`unsupported vault cipher ${String(box.cipher)}`);
  if (!/^[0-9a-f]{24}$/.test(box.iv) || !/^[0-9a-f]{32}$/.test(box.tag)) {
    throw new VaultCipherError("vault iv/tag is malformed");
  }
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(box.iv, "hex"));
  decipher.setAAD(Buffer.from(aad, "utf8"));
  decipher.setAuthTag(Buffer.from(box.tag, "hex"));
  try {
    return Buffer.concat([
      decipher.update(Buffer.from(box.ciphertext, "base64")),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    // Never interpolate the password or the ciphertext into the message.
    throw new VaultCipherError("vault contents could not be decrypted (wrong password or damaged file)");
  }
}
