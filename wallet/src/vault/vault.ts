/**
 * The encrypted vault file: `<walletDir>/vault.json`, mode 0600.
 *
 * One file holds every secret this wallet has, as MetaMask-style serialized
 * keyrings inside a single password-encrypted blob:
 *
 *   { "type": "HD Key Tree",    "mnemonic": "...", "hdPath": "m/44'/60'/0'/0", "accounts": [0, 1] }
 *   { "type": "Simple Key Pair", "privateKeys": ["0x..."] }
 *
 * Public metadata (labels, addresses, derivation indexes, the selected
 * account, networks) stays outside, in `wallets.json` and `networks.json`.
 * Nothing secret is ever written anywhere else: there is no password file, no
 * plaintext key file, and no per-account keystore.
 *
 * Writes are atomic. A write replaces the file with `rename(2)` after the
 * temporary file is fsynced, so an interrupted create, import or password
 * change leaves either the complete old vault or the complete new one.
 */
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import {
  defaultKdf,
  deriveKeys,
  open,
  seal,
  validKdf,
  verifierFor,
  verifierMatches,
  wipe,
  type KdfParams,
  type SealedBox,
  type VaultKeys,
} from "./crypto.ts";

export const VAULT_VERSION = 1;

export interface HdKeyring {
  type: "HD Key Tree";
  mnemonic: string;
  hdPath: string;
  /** Derivation indexes that have been handed out as accounts. */
  accounts: number[];
}

export interface SimpleKeyring {
  type: "Simple Key Pair";
  privateKeys: string[];
}

export type Keyring = HdKeyring | SimpleKeyring;

export interface VaultData {
  keyrings: Keyring[];
  /**
   * The shielded (Railgun) signer's passphrase: 32 random bytes, hex. Kept in
   * the vault so the one wallet password reaches it, and so a password change
   * never has to re-key the shielded data. Created on first use.
   */
  shieldedSecret?: string;
}

export interface VaultFile {
  version: number;
  kdf: KdfParams;
  verifier: string;
  /**
   * Marks a vault built by a test fixture or the demo for TEST FUNDS ONLY.
   * The only thing it changes is that wrong-password attempts are not
   * rate-limited, so a demo does not stall for minutes on a typo.
   *
   * It is set once, at creation, and only under the `test` capability profile.
   * It lives in the header, which GCM authenticates as additional data, so it
   * cannot be added to - or stripped from - an existing vault without the
   * password: any edit makes the ciphertext fail to open. That is why no
   * environment variable can turn it on for a real wallet.
   */
  demo?: true;
  box: SealedBox;
  createdAt: number;
  updatedAt: number;
}

export const DEFAULT_HD_PATH = "m/44'/60'/0'/0";

export class VaultError extends Error {
  readonly code:
    | "no_vault"
    | "vault_exists"
    | "bad_password"
    | "corrupt"
    | "permissions"
    | "locked_out"
    | "unknown_account"
    | "duplicate"
    | "bad_phrase"
    | "bad_key"
    | "no_phrase";

  constructor(code: VaultError["code"], message: string) {
    super(message);
    this.name = "VaultError";
    this.code = code;
  }
}

export function vaultPath(walletDir: string, env: NodeJS.ProcessEnv = process.env): string {
  return env.WALLET_VAULT_FILE ?? join(walletDir, "vault.json");
}

export function hasVault(path: string): boolean {
  return existsSync(path);
}

/**
 * The authenticated header. Covering it with GCM's AAD means nobody can lower
 * the scrypt cost, swap the salt or roll the version back on a vault they
 * cannot decrypt.
 */
function aadFor(file: Pick<VaultFile, "version" | "kdf" | "verifier" | "demo">): string {
  return JSON.stringify({
    version: file.version,
    kdf: file.kdf,
    verifier: file.verifier,
    // Covered by the AAD: flipping the demo marker invalidates the ciphertext.
    ...(file.demo ? { demo: true as const } : {}),
  });
}

function writePrivateAtomic(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, text, { mode: 0o600 });
  // fsync the contents before the rename, so a crash cannot leave a renamed
  // but empty vault behind.
  const handle = openSync(temp, "r+");
  try {
    fsyncSync(handle);
  } finally {
    closeSync(handle);
  }
  renameSync(temp, path);
  try {
    const dir = openSync(dirname(path), "r");
    try {
      fsyncSync(dir);
    } finally {
      closeSync(dir);
    }
  } catch {
    // Directory fsync is best effort; not every platform allows it.
  }
}

export function readVaultFile(path: string): VaultFile {
  if (!existsSync(path)) {
    throw new VaultError(
      "no_vault",
      `Wallet setup required: there is no encrypted vault at ${path}. Run \`pi-wallet init\` to create one, or \`pi-wallet restore\` to restore a recovery phrase.`,
    );
  }
  if (process.platform !== "win32") {
    const mode = statSync(path).mode & 0o777;
    if ((mode & 0o077) !== 0) {
      throw new VaultError(
        "permissions",
        `${path} is group/world-readable (mode ${mode.toString(8)}); chmod 600 it.`,
      );
    }
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new VaultError("corrupt", `${path} is not readable JSON.`);
  }
  const file = parsed as Partial<VaultFile>;
  if (
    file.version !== VAULT_VERSION ||
    !validKdf(file.kdf) ||
    typeof file.verifier !== "string" ||
    !file.box ||
    typeof file.box !== "object"
  ) {
    throw new VaultError("corrupt", `${path} is not a version ${VAULT_VERSION} wallet vault.`);
  }
  if (file.demo !== undefined && file.demo !== true) {
    throw new VaultError("corrupt", `${path} has an invalid demo marker.`);
  }
  return file as VaultFile;
}

/**
 * True when this vault is marked TEST FUNDS ONLY (see `VaultFile.demo`).
 * Readable while locked, because the marker is in the authenticated header.
 * An unreadable or missing vault is never a demo vault.
 */
export function isDemoVault(path: string): boolean {
  try {
    return readVaultFile(path).demo === true;
  } catch {
    return false;
  }
}

/** Fresh vault from a password and the keyrings it should hold. */
export function createVaultFile(
  path: string,
  password: string,
  data: VaultData,
  env: NodeJS.ProcessEnv = process.env,
  options: { demo?: boolean } = {},
): void {
  if (existsSync(path)) {
    throw new VaultError(
      "vault_exists",
      `A wallet vault already exists at ${path}. Remove it deliberately, or change the password instead of replacing the vault.`,
    );
  }
  const kdf = defaultKdf(env);
  const keys = deriveKeys(password, kdf);
  try {
    const now = Date.now();
    const header = {
      version: VAULT_VERSION,
      kdf,
      verifier: verifierFor(keys),
      ...(options.demo ? { demo: true as const } : {}),
    };
    const box = seal(keys.vault, JSON.stringify(data), aadFor(header));
    writePrivateAtomic(path, `${JSON.stringify({ ...header, box, createdAt: now, updatedAt: now }, null, 2)}\n`);
  } finally {
    wipe(keys);
  }
}

/**
 * Decrypt the vault. The caller owns the returned keys and MUST wipe them
 * (`wipe(keys)`); `VaultService` does this in a `finally` for every operation.
 */
export function openVaultFile(
  path: string,
  password: string,
): { file: VaultFile; data: VaultData; keys: VaultKeys } {
  const file = readVaultFile(path);
  const keys = deriveKeys(password, file.kdf);
  if (!verifierMatches(keys, file.verifier)) {
    wipe(keys);
    throw new VaultError("bad_password", "That is not the wallet password.");
  }
  let data: VaultData;
  try {
    data = JSON.parse(open(keys.vault, file.box, aadFor(file))) as VaultData;
  } catch (error) {
    wipe(keys);
    throw new VaultError("corrupt", error instanceof Error ? error.message : String(error));
  }
  if (!data || !Array.isArray(data.keyrings)) {
    wipe(keys);
    throw new VaultError("corrupt", "The vault decrypted but holds no keyrings.");
  }
  return { file, data, keys };
}

/** Re-seal the same vault (same password, same salt) with new contents. */
export function saveVaultFile(
  path: string,
  file: VaultFile,
  keys: VaultKeys,
  data: VaultData,
): void {
  const header = {
    version: file.version,
    kdf: file.kdf,
    verifier: file.verifier,
    ...(file.demo ? { demo: true as const } : {}),
  };
  const box = seal(keys.vault, JSON.stringify(data), aadFor(header));
  writePrivateAtomic(
    path,
    `${JSON.stringify({ ...header, box, createdAt: file.createdAt, updatedAt: Date.now() }, null, 2)}\n`,
  );
}

/**
 * Change the password: verify the old one, re-derive from a fresh salt, and
 * re-encrypt the whole vault in one atomic write. Addresses never change.
 */
export function rekeyVaultFile(
  path: string,
  oldPassword: string,
  newPassword: string,
  env: NodeJS.ProcessEnv = process.env,
): void {
  const { file, data, keys } = openVaultFile(path, oldPassword);
  let next: VaultKeys | undefined;
  try {
    const kdf = defaultKdf(env);
    next = deriveKeys(newPassword, kdf);
    const header = {
      version: VAULT_VERSION,
      kdf,
      verifier: verifierFor(next),
      ...(file.demo ? { demo: true as const } : {}),
    };
    const box = seal(next.vault, JSON.stringify(data), aadFor(header));
    writePrivateAtomic(
      path,
      `${JSON.stringify({ ...header, box, createdAt: file.createdAt, updatedAt: Date.now() }, null, 2)}\n`,
    );
  } finally {
    wipe(keys, next);
  }
}

/**
 * Move an existing vault aside before a deliberate replacement. The backup is
 * still a full encrypted vault under the OLD password: it keeps 0600, and the
 * caller tells the user it exists and that deleting it is their call. See
 * wallet/README.md ("Replacing a vault") for the lifecycle.
 */
export function backupVaultFile(path: string): string {
  const backup = `${path}.replaced-${Date.now()}`;
  renameSync(path, backup);
  return backup;
}
