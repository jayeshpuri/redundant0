/**
 * `wallets.json`: the public account list. Addresses, labels, which keyring an
 * account came from, its derivation index, and which account signs.
 *
 * Nothing here is secret, so it stays outside the encrypted vault and is
 * readable while the wallet is locked - that is what lets `/wallets`, the
 * footer and `wallet_status` show addresses and balances without a password.
 * The file is still written 0600: the set of addresses a person controls is
 * private even though it is not a secret.
 *
 * The vault is authoritative. If this file is lost, every address can be
 * rebuilt from the vault's keyrings (`VaultService.rebuildAccounts`); if it
 * disagrees with the vault, the vault wins.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getAddress } from "ethers";

export interface AccountEntry {
  address: string;
  label: string;
  /** "hd": derived from the vault's recovery phrase. "imported": its own key. */
  source: "imported" | "hd";
  /** HD accounts only: the index under m/44'/60'/0'/0. */
  index?: number;
  createdAt: number;
}

export interface AccountsFile {
  selected?: string;
  accounts: AccountEntry[];
}

export class AccountsError extends Error {
  readonly code:
    | "unknown_account"
    | "no_accounts"
    | "duplicate"
    | "selected_account"
    | "last_account";

  constructor(code: AccountsError["code"], message: string) {
    super(message);
    this.name = "AccountsError";
    this.code = code;
  }
}

export function accountsPath(walletDir: string, env: NodeJS.ProcessEnv = process.env): string {
  return env.WALLET_ACCOUNTS_FILE ?? join(walletDir, "wallets.json");
}

export function cleanLabel(label: string | undefined, fallback: string): string {
  return (label ?? "").replace(/[\x00-\x1f\x7f]/g, " ").trim().slice(0, 40) || fallback;
}

function writePrivate(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, text, { mode: 0o600 });
  renameSync(temp, path);
}

/**
 * Public account metadata. No method here can produce a key, a phrase or a
 * signature: everything secret goes through `VaultService`.
 */
export class AccountStore {
  readonly path: string;

  constructor(walletDir: string, env: NodeJS.ProcessEnv = process.env) {
    this.path = accountsPath(walletDir, env);
  }

  read(): AccountsFile {
    let file: AccountsFile = { accounts: [] };
    if (existsSync(this.path)) {
      if (process.platform !== "win32") {
        const mode = statSync(this.path).mode & 0o777;
        if ((mode & 0o077) !== 0) {
          // Not fatal: no secret leaks. Say so once and carry on.
          console.error(
            `[pi-wallet] ${this.path} is group/world-readable (mode ${mode.toString(8)}); chmod 600 it.`,
          );
        }
      }
      try {
        const parsed = JSON.parse(readFileSync(this.path, "utf8")) as AccountsFile;
        if (Array.isArray(parsed.accounts)) file = parsed;
      } catch {
        // Unreadable list: an empty one is correct. Startup then reports
        // "wallet setup required" rather than signing with a guess.
      }
    }
    if (!file.selected && file.accounts[0]) file.selected = file.accounts[0].address;
    return file;
  }

  save(file: AccountsFile): void {
    writePrivate(this.path, `${JSON.stringify(file, null, 2)}\n`);
  }

  list(): Array<AccountEntry & { selected: boolean }> {
    const file = this.read();
    return file.accounts.map((account) => ({
      ...account,
      selected: account.address === file.selected,
    }));
  }

  selected(): AccountEntry | undefined {
    const file = this.read();
    return file.accounts.find((account) => account.address === file.selected);
  }

  find(address: string): AccountEntry | undefined {
    const wanted = address.toLowerCase();
    return this.read().accounts.find((account) => account.address.toLowerCase() === wanted);
  }

  /** Highest HD index in use, or -1 when the phrase has no accounts yet. */
  highestHdIndex(): number {
    const indexes = this.read()
      .accounts.filter((account) => account.source === "hd")
      .map((account) => account.index ?? 0);
    return indexes.length ? Math.max(...indexes) : -1;
  }

  add(entry: AccountEntry, options: { select?: boolean } = {}): AccountEntry {
    const file = this.read();
    if (file.accounts.some((account) => account.address.toLowerCase() === entry.address.toLowerCase())) {
      throw new AccountsError(
        "duplicate",
        `${entry.address} is already one of this wallet's accounts.`,
      );
    }
    file.accounts.push(entry);
    if (options.select || !file.selected) file.selected = entry.address;
    this.save(file);
    return entry;
  }

  /** Replace the whole list, e.g. after restoring a different recovery phrase. */
  replace(accounts: AccountEntry[], selected?: string): void {
    this.save({ accounts, selected: selected ?? accounts[0]?.address });
  }

  select(address: string): AccountEntry {
    const file = this.read();
    const normalized = getAddress(address);
    const entry = file.accounts.find((account) => account.address === normalized);
    if (!entry) {
      throw new AccountsError("unknown_account", `${address} is not one of this wallet's accounts`);
    }
    file.selected = entry.address;
    this.save(file);
    return entry;
  }

  /**
   * Stop offering an address for signing. On-chain funds are untouched. The
   * selected account and the last remaining account are refused; an imported
   * account's key is removed from the vault by `VaultService.removeAccount`,
   * which calls this after it has re-sealed the vault.
   */
  remove(address: string): AccountEntry {
    const file = this.read();
    const entry = file.accounts.find(
      (account) => account.address.toLowerCase() === address.toLowerCase(),
    );
    if (!entry) {
      throw new AccountsError("unknown_account", `${address} is not one of this wallet's accounts`);
    }
    if (file.selected && entry.address.toLowerCase() === file.selected.toLowerCase()) {
      throw new AccountsError(
        "selected_account",
        `${entry.label} is the selected signing account; select another account first.`,
      );
    }
    if (file.accounts.length <= 1) {
      throw new AccountsError(
        "last_account",
        "This is the only account; add another one before removing it.",
      );
    }
    file.accounts = file.accounts.filter(
      (account) => account.address.toLowerCase() !== entry.address.toLowerCase(),
    );
    this.save(file);
    return entry;
  }
}
