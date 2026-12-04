/**
 * Multiple accounts (MetaMask `mm wallet create|list|select`, byok style).
 *
 * - `key` (0600 raw private key): the original single account, shown as an
 *   "imported" account. Existing setups and `make demo` keep working.
 * - `keystore.json`: an ethers JSON keystore (scrypt + AES) holding one HD
 *   mnemonic, created on the first `wallet_account_create`. Accounts are
 *   derived at m/44'/60'/0'/0/i. Its password is the one the user chose at
 *   setup: it is never generated and never written to disk. The wallet server
 *   asks the human for it (Pi's masked prompt) at every signature and passes
 *   it in memory (`{ password }`); it never comes from a tool argument.
 *   WALLET_PASSWORD_FILE (0600) remains only as an explicit opt-in for
 *   headless test runs; `make demo` never writes one.
 * - `wallets.json`: account list and the selected account (no secrets).
 * - `imported/<address>.json`: one ethers JSON keystore per private key the
 *   user pasted with `pi-wallet import-key` (same password as keystore.json).
 * - `phrases/<address>.json`: one ethers HD keystore per additional recovery
 *   phrase. Importing a phrase adds its index-0 account without replacing the
 *   primary keystore or any existing account. Explicit `--replace` remains
 *   available for the make-demo wallet replacement flow.
 *
 * The mnemonic never leaves this module through MCP.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { HDNodeWallet, Mnemonic, Wallet, encryptKeystoreJson, getAddress, randomBytes } from "ethers";

import type { WalletMcpConfig } from "../config.ts";
import { readPrivateKey } from "../config.ts";

export interface AccountEntry {
    address: string;
    label: string;
    source: "imported" | "hd" | "phrase";
    index?: number;
    /** Imported keys/phrases: encrypted keystore path, relative to the wallet directory. */
    keystore?: string;
    createdAt: number;
}

export interface AccountsFile {
    selected?: string;
    accounts: AccountEntry[];
}

export class AccountsError extends Error {
    readonly code:
        | "no_password"
        | "wrong_password"
        | "bad_password_file"
        | "unknown_account"
        | "no_accounts"
        | "keystore"
        | "keystore_exists"
        | "bad_phrase"
        | "bad_key"
        | "duplicate"
        | "selected_account"
        | "last_account";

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

/** Lowercase, single-spaced phrase; throws if it is not a valid BIP-39 phrase. */
export function normalizePhrase(phrase: string): string {
    const normalized = phrase.trim().toLowerCase().split(/\s+/).join(" ");
    const words = normalized ? normalized.split(" ").length : 0;
    if (![12, 15, 18, 21, 24].includes(words) || !Mnemonic.isValidMnemonic(normalized)) {
        throw new AccountsError(
            "bad_phrase",
            `That is not a valid recovery phrase (${words} words; expected 12, 15, 18, 21 or 24 BIP-39 words with a valid checksum).`,
        );
    }
    return normalized;
}

/** 0x-prefixed 32-byte hex key; throws on anything else. */
export function normalizePrivateKey(key: string): string {
    const trimmed = key.trim();
    const hex = trimmed.startsWith("0x") || trimmed.startsWith("0X") ? trimmed.slice(2) : trimmed;
    if (!/^[0-9a-fA-F]{64}$/.test(hex) || /^0+$/.test(hex)) {
        throw new AccountsError(
            "bad_key",
            "That is not a private key (expected 64 hex characters, optionally starting with 0x).",
        );
    }
    return `0x${hex.toLowerCase()}`;
}

function scryptN(): number {
    return Number(process.env.WALLET_KEYSTORE_SCRYPT_N ?? 131072);
}

function cleanLabel(label: string | undefined, fallback: string): string {
    return (
        (label ?? "")
            .replace(/[\x00-\x1f\x7f]/g, " ")
            .trim()
            .slice(0, 40) || fallback
    );
}

/** The user-chosen wallet password must be at least this long when it is created. */
export const MIN_PASSWORD_LENGTH = 10;

/** Was this a wrong password (ethers' keystore decryption), as opposed to a broken file? */
export function isWrongPassword(error: unknown): boolean {
    if (error instanceof AccountsError) return error.code === "wrong_password";
    return /incorrect password|invalid password/i.test(error instanceof Error ? error.message : String(error));
}

function readPassword(paths: AccountPaths, inMemory?: string): string {
    if (inMemory !== undefined) {
        if (inMemory.length < 8) throw new AccountsError("wrong_password", "wrong wallet password");
        return inMemory;
    }
    if (!paths.passwordFile) {
        throw new AccountsError(
            "no_password",
            "This needs your wallet password; the wallet asks you for it when it signs. The model never supplies it.",
        );
    }
    if (!existsSync(paths.passwordFile))
        throw new AccountsError("bad_password_file", `${paths.passwordFile} does not exist`);
    if (process.platform !== "win32" && (statSync(paths.passwordFile).mode & 0o077) !== 0) {
        throw new AccountsError("bad_password_file", `${paths.passwordFile} is group/world-readable; chmod 600 it.`);
    }
    const password = readFileSync(paths.passwordFile, "utf8").trim();
    if (password.length < 8)
        throw new AccountsError("bad_password_file", "keystore password must be at least 8 characters");
    return password;
}

export class AccountStore {
    private readonly config: WalletMcpConfig;
    private readonly paths: AccountPaths;
    private readonly password: string | undefined;
    private root: HDNodeWallet | undefined;

    /**
     * `password`: the user's wallet password, held only by this instance (keep
     * the instance short-lived: it caches the decrypted HD root). Without it the
     * explicit WALLET_PASSWORD_FILE opt-in is used, else password-needing calls
     * throw `no_password`. Listing and selecting accounts never need it.
     */
    constructor(
        config: WalletMcpConfig,
        paths: AccountPaths = accountPaths(config),
        options: { password?: string } = {},
    ) {
        this.config = config;
        this.paths = paths;
        this.password = options.password;
    }

    /** True when a password is available without asking (in memory or the opt-in file). */
    hasPassword(): boolean {
        return this.password !== undefined || Boolean(this.paths.passwordFile);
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
        const password = readPassword(this.paths, this.password);
        if (!existsSync(this.paths.keystoreFile)) {
            if (!createIfMissing) throw new AccountsError("keystore", "no HD keystore yet; create an account first");
            const mnemonic = Mnemonic.fromEntropy(randomBytes(16));
            const root = HDNodeWallet.fromMnemonic(mnemonic, "m/44'/60'/0'/0/0");
            const n = scryptN();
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
            if (isWrongPassword(error)) throw new AccountsError("wrong_password", "wrong wallet password");
            throw new AccountsError(
                "keystore",
                `cannot decrypt ${this.paths.keystoreFile}: ${(error as Error).message}`,
            );
        }
    }

    private async derive(index: number): Promise<HDNodeWallet> {
        const root = await this.hdRoot(false);
        return HDNodeWallet.fromMnemonic(root.mnemonic!, `m/44'/60'/0'/0/${index}`);
    }

    /** Recovery phrase for the primary HD wallet or an additional phrase-backed account. */
    async recoveryPhrase(address?: string): Promise<string> {
        if (!address) return (await this.hdRoot(false)).mnemonic!.phrase;
        const entry = this.read().accounts.find((account) => account.address.toLowerCase() === address.toLowerCase());
        if (!entry) throw new AccountsError("unknown_account", `${address} is not one of this wallet's accounts`);
        if (entry.source === "hd") return (await this.hdRoot(false)).mnemonic!.phrase;
        if (entry.source !== "phrase" || !entry.keystore) {
            throw new AccountsError("keystore", `${entry.label} has no recovery phrase`);
        }
        const decrypted = await this.decryptAccountKeystore(entry);
        if (!(decrypted instanceof HDNodeWallet) || !decrypted.mnemonic) {
            throw new AccountsError("keystore", `${entry.keystore} holds no mnemonic`);
        }
        return decrypted.mnemonic.phrase;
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
            label: cleanLabel(label, `account ${index}`),
            source: "hd",
            index,
            createdAt: Date.now(),
        };
        file.accounts.push(entry);
        this.save(file);
        return entry;
    }

    /**
     * Add an existing recovery phrase's first account (m/44'/60'/0'/0/0).
     * The first phrase becomes the primary keystore; later phrases get their own
     * encrypted file and leave every existing account untouched. `replace`
     * explicitly swaps only the primary HD wallet and keeps its old keystore.
     */
    async importPhrase(phrase: string, options: { label?: string; replace?: boolean } = {}): Promise<AccountEntry> {
        const normalized = normalizePhrase(phrase);
        const password = readPassword(this.paths, this.password);
        const file = this.read();
        const mnemonic = Mnemonic.fromPhrase(normalized);
        const root = HDNodeWallet.fromMnemonic(mnemonic, "m/44'/60'/0'/0/0");
        const existing = file.accounts.find((account) => account.address === root.address);
        if (existing && !(options.replace && existing.source === "hd")) {
            throw new AccountsError(
                "duplicate",
                `${root.address} is already one of this wallet's accounts (${existing.label}).`,
            );
        }
        const json = await encryptKeystoreJson(
            {
                address: root.address,
                privateKey: root.privateKey,
                mnemonic: { entropy: mnemonic.entropy, path: root.path ?? undefined, locale: "en" },
            },
            password,
            { scrypt: { N: scryptN() } },
        );

        if (existsSync(this.paths.keystoreFile) && !options.replace) {
            const target = join(this.phrasesDir(), `${root.address}.json`);
            writePrivate(target, json);
            const entry: AccountEntry = {
                address: root.address,
                label: cleanLabel(options.label, "imported phrase"),
                source: "phrase",
                index: 0,
                keystore: relative(this.walletDir(), target),
                createdAt: Date.now(),
            };
            file.accounts.push(entry);
            file.selected = entry.address;
            this.save(file);
            return entry;
        }

        if (existsSync(this.paths.keystoreFile) && options.replace) {
            renameSync(this.paths.keystoreFile, `${this.paths.keystoreFile}.replaced-${Date.now()}`);
            file.accounts = file.accounts.filter((account) => account.source !== "hd");
        }
        writePrivate(this.paths.keystoreFile, json);
        this.root = root;
        const entry: AccountEntry = {
            address: root.address,
            label: cleanLabel(options.label, "main"),
            source: "hd",
            index: 0,
            createdAt: Date.now(),
        };
        file.accounts = file.accounts.filter((account) => account.address !== entry.address);
        file.accounts.push(entry);
        file.selected = entry.address;
        this.save(file);
        return entry;
    }

    /**
     * Remove an account from the list. On-chain funds are unaffected; the
     * address simply stops being offered for signing. Refuses the selected
     * account (switch first) and the last remaining account. An imported key's
     * encrypted file is deleted; HD entries stay derivable from the phrase.
     */
    remove(address: string): AccountEntry {
        const file = this.read();
        const entry = file.accounts.find((account) => account.address.toLowerCase() === address.toLowerCase());
        if (!entry) throw new AccountsError("unknown_account", `${address} is not one of this wallet's accounts`);
        if (file.selected && entry.address.toLowerCase() === file.selected.toLowerCase()) {
            throw new AccountsError(
                "selected_account",
                `${entry.label} is the selected signing account; select another account first.`,
            );
        }
        if (file.accounts.length <= 1) {
            throw new AccountsError("last_account", "This is the only account; add another one before removing it.");
        }
        const keystorePath =
            entry.keystore && (entry.source === "imported" || entry.source === "phrase")
                ? this.accountKeystorePath(entry)
                : undefined;
        file.accounts = file.accounts.filter(
            (account) => account.address.toLowerCase() !== entry.address.toLowerCase(),
        );
        this.save(file);
        if (keystorePath) rmSync(keystorePath, { force: true });
        return entry;
    }

    /** Encrypt a pasted private key under the wallet password and select it. */
    async importKey(privateKey: string, options: { label?: string } = {}): Promise<AccountEntry> {
        const key = normalizePrivateKey(privateKey);
        const password = readPassword(this.paths, this.password);
        const wallet = new Wallet(key);
        const file = this.read();
        const existing = file.accounts.find((account) => account.address === wallet.address);
        if (existing) {
            throw new AccountsError(
                "duplicate",
                `${wallet.address} is already one of this wallet's accounts (${existing.label}).`,
            );
        }
        const target = join(this.importedDir(), `${wallet.address}.json`);
        const json = await encryptKeystoreJson({ address: wallet.address, privateKey: key }, password, {
            scrypt: { N: scryptN() },
        });
        writePrivate(target, json);
        const entry: AccountEntry = {
            address: wallet.address,
            label: cleanLabel(options.label, "imported key"),
            source: "imported",
            keystore: relative(this.walletDir(), target),
            createdAt: Date.now(),
        };
        file.accounts.push(entry);
        file.selected = entry.address;
        this.save(file);
        return entry;
    }

    private walletDir(): string {
        return dirname(this.paths.keystoreFile);
    }

    private importedDir(): string {
        return join(this.walletDir(), "imported");
    }

    private phrasesDir(): string {
        return join(this.walletDir(), "phrases");
    }

    private accountKeystorePath(entry: AccountEntry): string {
        if (!entry.keystore) throw new AccountsError("keystore", `${entry.label} has no encrypted keystore`);
        const path = resolve(this.walletDir(), entry.keystore);
        const allowed = entry.source === "phrase" ? this.phrasesDir() : this.importedDir();
        if (relative(allowed, path).startsWith("..")) {
            throw new AccountsError("keystore", `refusing keystore path outside ${allowed}`);
        }
        return path;
    }

    private async decryptAccountKeystore(entry: AccountEntry): Promise<Wallet | HDNodeWallet> {
        const path = this.accountKeystorePath(entry);
        try {
            const decrypted = await Wallet.fromEncryptedJson(
                readFileSync(path, "utf8"),
                readPassword(this.paths, this.password),
            );
            if (decrypted.address !== entry.address) throw new Error("address mismatch");
            return decrypted;
        } catch (error) {
            if (error instanceof AccountsError) throw error;
            if (isWrongPassword(error)) throw new AccountsError("wrong_password", "wrong wallet password");
            throw new AccountsError("keystore", `cannot decrypt ${path}: ${(error as Error).message}`);
        }
    }

    /** Private key for an account. Only called inside the wallet process. */
    async privateKeyFor(address: string): Promise<string> {
        const file = this.read();
        const entry = file.accounts.find((account) => account.address.toLowerCase() === address.toLowerCase());
        if (!entry) throw new AccountsError("unknown_account", `${address} is not one of this wallet's accounts`);
        if (entry.keystore && (entry.source === "imported" || entry.source === "phrase")) {
            return (await this.decryptAccountKeystore(entry)).privateKey;
        }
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

/**
 * Startup: the selected account's ADDRESS (public, from wallets.json or the
 * legacy key file). No key is decrypted: the wallet starts locked and asks
 * the user for the password at each signature.
 */
export function readSelectedAddress(config: WalletMcpConfig): string | undefined {
    return new AccountStore(config).selected()?.address;
}

/**
 * Check a password against the wallet: it must decrypt the HD keystore (or,
 * without one, the selected imported key). Used when re-entering the password
 * for an import, so every keystore stays under the one user-chosen password.
 */
export async function verifyWalletPassword(
    config: WalletMcpConfig,
    password: string,
    paths: AccountPaths = accountPaths(config),
): Promise<boolean> {
    const store = new AccountStore(config, { ...paths, passwordFile: undefined }, { password });
    try {
        if (store.hasKeystore()) {
            await Wallet.fromEncryptedJson(readFileSync(paths.keystoreFile, "utf8"), password);
            return true;
        }
        const encrypted = store.list().find((account) => account.source === "imported" && account.keystore);
        if (!encrypted) return true; // nothing encrypted yet: this password becomes the wallet password
        await store.privateKeyFor(encrypted.address);
        return true;
    } catch (error) {
        if (isWrongPassword(error)) return false;
        throw error;
    }
}
