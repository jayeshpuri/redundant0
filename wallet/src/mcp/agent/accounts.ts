/**
 * Multiple accounts (MetaMask `mm wallet create|list|select`, byok style).
 *
 * - `key` (0600 raw private key): the original single account, shown as an
 *   "imported" account. Existing setups and `make demo` keep working.
 * - `keystore.json`: an ethers JSON keystore (scrypt + AES) holding one HD
 *   mnemonic, created on the first `wallet_account_create`. Accounts are
 *   derived at m/44'/60'/0'/0/i. Its password comes from WALLET_PASSWORD_FILE
 *   (0600), never from a tool argument.
 * - `wallets.json`: account list and the selected account (no secrets).
 *
 * The mnemonic never leaves this module through MCP.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { HDNodeWallet, Mnemonic, Wallet, encryptKeystoreJson, getAddress, randomBytes } from "ethers";

import type { WalletMcpConfig } from "../config.ts";
import { readPrivateKey } from "../config.ts";

export interface AccountEntry {
  address: string;
  label: string;
  source: "imported" | "hd";
  index?: number;
  createdAt: number;
}

export interface AccountsFile {
  selected?: string;
  accounts: AccountEntry[];
}

export class AccountsError extends Error {
  readonly code: "no_password" | "bad_password_file" | "unknown_account" | "no_accounts" | "keystore";

  constructor(code: AccountsError["code"], message: string) {
    super(message);
    this.name = "AccountsError";
    this.code = code;
  }
}

export interface AccountPaths {
  accountsFile: string;
  keystoreFile: string;
  passwordFile?: string;
}

export function accountPaths(config: WalletMcpConfig, env: NodeJS.ProcessEnv = process.env): AccountPaths {
  return {
    accountsFile: env.WALLET_ACCOUNTS_FILE ?? join(config.walletDir, "wallets.json"),
    keystoreFile: env.WALLET_KEYSTORE_FILE ?? join(config.walletDir, "keystore.json"),
    passwordFile: env.WALLET_PASSWORD_FILE,
  };
}

function writePrivate(path: string, text: string) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, text, { mode: 0o600 });
  renameSync(temp, path);
}

function readPassword(paths: AccountPaths): string {
  if (!paths.passwordFile) {
    throw new AccountsError(
      "no_password",
      "HD accounts need WALLET_PASSWORD_FILE (a 0600 file with the keystore password). The model never supplies it.",
    );
  }
  if (!existsSync(paths.passwordFile)) throw new AccountsError("bad_password_file", `${paths.passwordFile} does not exist`);
  if (process.platform !== "win32" && (statSync(paths.passwordFile).mode & 0o077) !== 0) {
    throw new AccountsError("bad_password_file", `${paths.passwordFile} is group/world-readable; chmod 600 it.`);
  }
  const password = readFileSync(paths.passwordFile, "utf8").trim();
  if (password.length < 8) throw new AccountsError("bad_password_file", "keystore password must be at least 8 characters");
  return password;
}

export class AccountStore {
  private readonly config: WalletMcpConfig;
  private readonly paths: AccountPaths;
  private root: HDNodeWallet | undefined;

  constructor(config: WalletMcpConfig, paths: AccountPaths = accountPaths(config)) {
    this.config = config;
    this.paths = paths;
  }

  /** Accounts file, synthesizing the legacy key-file account when needed. */
  read(): AccountsFile {
    let file: AccountsFile = { accounts: [] };
    if (existsSync(this.paths.accountsFile)) {
      try {
        const parsed = JSON.parse(readFileSync(this.paths.accountsFile, "utf8")) as AccountsFile;
        if (Array.isArray(parsed.accounts)) file = parsed;
      } catch {
        // Unreadable list: fall back to the key file below.
      }
    }
    const legacyKey = safeLegacyKey(this.config);
    if (legacyKey) {
      const address = new Wallet(legacyKey).address;
      if (!file.accounts.some((account) => account.address === address)) {
        file.accounts.unshift({ address, label: "key file", source: "imported", createdAt: 0 });
      }
    }
    if (!file.selected && file.accounts[0]) file.selected = file.accounts[0].address;
    return file;
  }

  private save(file: AccountsFile) {
    writePrivate(this.paths.accountsFile, `${JSON.stringify(file, null, 2)}\n`);
  }

  list(): Array<AccountEntry & { selected: boolean }> {
    const file = this.read();
    return file.accounts.map((account) => ({ ...account, selected: account.address === file.selected }));
  }

  selected(): AccountEntry | undefined {
    const file = this.read();
    return file.accounts.find((account) => account.address === file.selected);
  }

  hasKeystore(): boolean {
    return existsSync(this.paths.keystoreFile);
  }

  private async hdRoot(createIfMissing: boolean): Promise<HDNodeWallet> {
    if (this.root) return this.root;
    const password = readPassword(this.paths);
    if (!existsSync(this.paths.keystoreFile)) {
      if (!createIfMissing) throw new AccountsError("keystore", "no HD keystore yet; create an account first");
      const mnemonic = Mnemonic.fromEntropy(randomBytes(16));
      const root = HDNodeWallet.fromMnemonic(mnemonic, "m/44'/60'/0'/0/0");
      const n = Number(process.env.WALLET_KEYSTORE_SCRYPT_N ?? 131072);
      const json = await encryptKeystoreJson(
        {
          address: root.address,
          privateKey: root.privateKey,
          mnemonic: { entropy: mnemonic.entropy, path: root.path ?? undefined, locale: "en" },
        },
        password,
        { scrypt: { N: n } },
      );
      writePrivate(this.paths.keystoreFile, json);
      this.root = root;
      return root;
    }
    try {
      const decrypted = await Wallet.fromEncryptedJson(readFileSync(this.paths.keystoreFile, "utf8"), password);
      if (!(decrypted instanceof HDNodeWallet) || !decrypted.mnemonic) {
        throw new AccountsError("keystore", "keystore.json holds no mnemonic");
      }
      this.root = decrypted;
      return decrypted;
    } catch (error) {
      if (error instanceof AccountsError) throw error;
      throw new AccountsError("keystore", `cannot decrypt ${this.paths.keystoreFile}: ${(error as Error).message}`);
    }
  }

  private async derive(index: number): Promise<HDNodeWallet> {
    const root = await this.hdRoot(false);
    return HDNodeWallet.fromMnemonic(root.mnemonic!, `m/44'/60'/0'/0/${index}`);
  }

  /** Derives the next HD account (creating the keystore on first use). Does not select it. */
  async create(label: string): Promise<AccountEntry> {
    await this.hdRoot(true);
    const file = this.read();
    const used = file.accounts.filter((account) => account.source === "hd").map((account) => account.index ?? 0);
    const index = used.length ? Math.max(...used) + 1 : 0;
    const wallet = await this.derive(index);
    const entry: AccountEntry = {
      address: wallet.address,
      label: label.replace(/[\x00-\x1f\x7f]/g, " ").trim().slice(0, 40) || `account ${index}`,
      source: "hd",
      index,
      createdAt: Date.now(),
    };
    file.accounts.push(entry);
    this.save(file);
    return entry;
  }

  /** Private key for an account. Only called inside the wallet process. */
  async privateKeyFor(address: string): Promise<string> {
    const file = this.read();
    const entry = file.accounts.find((account) => account.address.toLowerCase() === address.toLowerCase());
    if (!entry) throw new AccountsError("unknown_account", `${address} is not one of this wallet's accounts`);
    if (entry.source === "imported") {
      const key = safeLegacyKey(this.config);
      if (!key || new Wallet(key).address !== entry.address) {
        throw new AccountsError("unknown_account", `the key file no longer holds ${entry.address}`);
      }
      return key;
    }
    return (await this.derive(entry.index ?? 0)).privateKey;
  }

  select(address: string): AccountEntry {
    const file = this.read();
    const normalized = getAddress(address);
    const entry = file.accounts.find((account) => account.address === normalized);
    if (!entry) throw new AccountsError("unknown_account", `${address} is not one of this wallet's accounts`);
    file.selected = entry.address;
    this.save(file);
    return entry;
  }
}

function safeLegacyKey(config: WalletMcpConfig): string | undefined {
  try {
    return readPrivateKey(config);
  } catch {
    return undefined;
  }
}

/** Startup: key of the selected account (HD needs the password file), else the key file. */
export async function readSelectedPrivateKey(config: WalletMcpConfig): Promise<string | undefined> {
  const store = new AccountStore(config);
  const selected = store.selected();
  if (!selected) return readPrivateKey(config);
  return store.privateKeyFor(selected.address);
}
