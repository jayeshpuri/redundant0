/**
 * The locked signer boundary.
 *
 * One service owns vault encryption, keyring restoration, signing and
 * locking, and both the `pi-wallet` CLI and the wallet MCP server go through
 * it. It is modelled on MetaMask's KeyringController - an encrypted persisted
 * vault, password-based unlock, in-memory keyrings, and a lock that clears
 * secrets - with one deliberate difference required by an agent-facing threat
 * model: there is no unlock session. Every operation decrypts, does exactly
 * the one thing it was asked to do, wipes its key material, and returns to
 * locked. Callers receive a signature or a signed transaction; no method
 * hands a private key back to CLI, MCP or tool code.
 *
 * Public account data (addresses, labels, selection) is served while locked,
 * straight from `wallets.json`.
 */
import { randomBytes as cryptoRandomBytes } from "node:crypto";
import { existsSync, renameSync } from "node:fs";
import {
  HDNodeWallet,
  Mnemonic,
  SigningKey,
  Transaction,
  Wallet,
  getAddress,
  randomBytes,
} from "ethers";

import { AccountStore, cleanLabel, type AccountEntry } from "./accounts.ts";
import { wipe } from "./crypto.ts";
import {
  canonicalDigest,
  typedDataDigest,
  withinFeeBound,
  PayloadMismatchError,
  type ApprovedRequest,
  type FeeBound,
  type SigningRequest,
} from "./digest.ts";
import {
  clearLockout,
  describeWait,
  lockoutPath,
  recordFailure,
  remainingLockoutMs,
} from "./lockout.ts";
import { assertPassword } from "./password.ts";
import { assertTestProfile } from "./release.ts";
import {
  backupVaultFile,
  createVaultFile,
  DEFAULT_HD_PATH,
  hasVault,
  isDemoVault,
  openVaultFile,
  saveVaultFile,
  rekeyVaultFile,
  VaultError,
  vaultPath,
  type HdKeyring,
  type SimpleKeyring,
  type VaultData,
} from "./vault.ts";

export interface VaultServiceOptions {
  walletDir: string;
  env?: NodeJS.ProcessEnv;
}

export interface VaultStatus {
  /** Has setup happened at all? */
  initialised: boolean;
  /** Always true outside an in-flight operation: there is no unlock session. */
  locked: boolean;
  accounts: Array<AccountEntry & { selected: boolean }>;
  selected?: AccountEntry;
  /** 0 when a password attempt is allowed now. */
  lockoutMs: number;
  vaultFile: string;
}

/** What a caller gets back from a signing operation. Never a key. */
export interface SignedTransaction {
  /** RLP-encoded signed transaction, ready to broadcast. */
  raw: string;
  hash: string;
  nonce: number;
  from: string;
}

export class VaultService {
  private readonly dir: string;
  private readonly env: NodeJS.ProcessEnv;
  readonly accounts: AccountStore;

  constructor(options: VaultServiceOptions) {
    this.dir = options.walletDir;
    this.env = options.env ?? process.env;
    this.accounts = new AccountStore(this.dir, this.env);
  }

  private get vault(): string {
    return vaultPath(this.dir, this.env);
  }

  private get lockout(): string {
    return lockoutPath(this.dir, this.env);
  }

  // ---------------------------------------------------------------- locked

  initialised(): boolean {
    return hasVault(this.vault);
  }

  /** There is never a resident key, so the wallet is always locked. */
  locked(): boolean {
    return true;
  }

  /** Interface parity with MetaMask's `setLocked`; nothing is ever resident. */
  lock(): void {
    // No-op by construction. Kept so every surface can say "lock" and mean it.
  }

  listAccounts(): Array<AccountEntry & { selected: boolean }> {
    return this.accounts.list();
  }

  selectedAccount(): AccountEntry | undefined {
    return this.accounts.selected();
  }

  selectAccount(address: string): AccountEntry {
    return this.accounts.select(address);
  }

  status(): VaultStatus {
    return {
      initialised: this.initialised(),
      locked: true,
      accounts: this.listAccounts(),
      selected: this.selectedAccount(),
      lockoutMs: this.demoVault() ? 0 : remainingLockoutMs(this.lockout),
      vaultFile: this.vault,
    };
  }

  /**
   * TEST FUNDS ONLY marker, set at creation by a test fixture or the demo.
   * Its only effect is to skip the wrong-password rate limit, so a demo does
   * not stall for minutes after a typo. It cannot be turned on for an
   * existing wallet: the marker is authenticated with the vault's ciphertext.
   */
  demoVault(): boolean {
    return isDemoVault(this.vault);
  }

  requireSetup(): void {
    if (!this.initialised()) {
      throw new VaultError(
        "no_vault",
        "Wallet setup required: no encrypted vault exists yet. Run `pi-wallet init` to create one, or `pi-wallet restore` to restore a recovery phrase.",
      );
    }
  }

  // ------------------------------------------------------------ unlocking

  /**
   * Decrypt, run `fn`, then wipe. The only way any secret material is reached
   * anywhere in the wallet. Wrong passwords feed the lockout counter.
   */
  private async withVault<T>(
    password: string,
    fn: (unlocked: Unlocked) => Promise<T> | T,
  ): Promise<T> {
    this.requireSetup();
    // A demo vault is not rate-limited: waiting minutes after a typo would
    // make the demo unusable, and it holds test funds by construction.
    const demo = this.demoVault();
    const waiting = demo ? 0 : remainingLockoutMs(this.lockout);
    if (waiting > 0) {
      throw new VaultError(
        "locked_out",
        `Too many wrong passwords. Try again in ${describeWait(waiting)}.`,
      );
    }
    let session: ReturnType<typeof openVaultFile>;
    try {
      session = openVaultFile(this.vault, password);
    } catch (error) {
      if (error instanceof VaultError && error.code === "bad_password" && !demo) {
        const state = recordFailure(this.lockout);
        const next = remainingLockoutMs(this.lockout);
        throw new VaultError(
          "bad_password",
          next > 0
            ? `That is not the wallet password (${state.failedAttempts} wrong attempts; locked for ${describeWait(next)}).`
            : "That is not the wallet password.",
        );
      }
      throw error;
    }
    if (!demo) clearLockout(this.lockout);
    const unlocked = new Unlocked(this.vault, session);
    try {
      return await fn(unlocked);
    } finally {
      unlocked.dispose();
    }
  }

  /** True when the password is right. Feeds the lockout counter like any attempt. */
  async verifyPassword(password: string): Promise<boolean> {
    try {
      await this.withVault(password, () => true);
      return true;
    } catch (error) {
      if (error instanceof VaultError && error.code === "bad_password") return false;
      throw error;
    }
  }

  // ------------------------------------------------------------------ setup

  /**
   * Brand new wallet. The recovery phrase is generated locally, encrypted
   * before anything is returned, and handed back exactly once so the caller
   * can show it for an offline backup. It is never written anywhere else.
   */
  async createVault(
    password: string,
    options: { label?: string; demo?: boolean } = {},
  ): Promise<{ account: AccountEntry; recoveryPhrase: string }> {
    if (options.demo) assertTestProfile("marking a vault TEST FUNDS ONLY (no password rate limiting)");
    assertPassword(password);
    if (this.initialised()) {
      throw new VaultError(
        "vault_exists",
        `A wallet vault already exists at ${this.vault}. Use \`pi-wallet password\` to change its password, or restore deliberately with \`pi-wallet restore --replace\`.`,
      );
    }
    const mnemonic = Mnemonic.fromEntropy(randomBytes(16));
    const data: VaultData = {
      keyrings: [{ type: "HD Key Tree", mnemonic: mnemonic.phrase, hdPath: DEFAULT_HD_PATH, accounts: [0] }],
      shieldedSecret: cryptoRandomBytes(32).toString("hex"),
    };
    createVaultFile(this.vault, password, data, this.env, { demo: options.demo });
    const first = HDNodeWallet.fromPhrase(mnemonic.phrase, undefined, `${DEFAULT_HD_PATH}/0`);
    const entry: AccountEntry = {
      address: first.address,
      label: cleanLabel(options.label, "main"),
      source: "hd",
      index: 0,
      createdAt: Date.now(),
    };
    this.accounts.replace([entry], entry.address);
    clearLockout(this.lockout);
    return { account: entry, recoveryPhrase: mnemonic.phrase };
  }

  /**
   * Restore a recovery phrase into a new encrypted vault. This is also how a
   * forgotten password is recovered from: the phrase is the recovery root,
   * the password is only local access.
   */
  async restoreVault(
    recoveryPhrase: string,
    password: string,
    options: { label?: string; replace?: boolean; demo?: boolean } = {},
  ): Promise<{ account: AccountEntry; backup?: string }> {
    assertPassword(password);
    if (options.demo) assertTestProfile("marking a vault TEST FUNDS ONLY (no password rate limiting)");
    const phrase = normalizePhrase(recoveryPhrase);
    let backup: string | undefined;
    if (this.initialised()) {
      if (!options.replace) {
        throw new VaultError(
          "vault_exists",
          `A wallet vault already exists at ${this.vault}. Restoring over it replaces every account; re-run with --replace if that is what you mean.`,
        );
      }
      backup = backupVaultFile(this.vault);
    }
    const data: VaultData = {
      keyrings: [{ type: "HD Key Tree", mnemonic: phrase, hdPath: DEFAULT_HD_PATH, accounts: [0] }],
      shieldedSecret: cryptoRandomBytes(32).toString("hex"),
    };
    try {
      createVaultFile(this.vault, password, data, this.env, { demo: options.demo });
    } catch (error) {
      // Put the old vault back rather than leaving the user with neither.
      if (backup && !existsSync(this.vault)) renameSync(backup, this.vault);
      throw error;
    }
    const first = HDNodeWallet.fromPhrase(phrase, undefined, `${DEFAULT_HD_PATH}/0`);
    const entry: AccountEntry = {
      address: first.address,
      label: cleanLabel(options.label, "main"),
      source: "hd",
      index: 0,
      createdAt: Date.now(),
    };
    this.accounts.replace([entry], entry.address);
    clearLockout(this.lockout);
    return { account: entry, backup };
  }

  /** Derive the next account from the vault's recovery phrase. */
  async addAccount(password: string, options: { label?: string } = {}): Promise<AccountEntry> {
    return this.withVault(password, (unlocked) => {
      const hd = unlocked.hdKeyring();
      const index = hd.accounts.length ? Math.max(...hd.accounts) + 1 : 0;
      const wallet = HDNodeWallet.fromPhrase(hd.mnemonic, undefined, `${hd.hdPath}/${index}`);
      // Monotonic: a removed index is never handed out again, so a removed
      // account cannot silently come back under a new label.
      hd.accounts = [...new Set([...hd.accounts, index])].sort((a, b) => a - b);
      unlocked.save();
      return this.accounts.add({
        address: wallet.address,
        label: cleanLabel(options.label, `account ${index}`),
        source: "hd",
        index,
        createdAt: Date.now(),
      });
    });
  }

  /**
   * Import a private key as its own account. Like MetaMask, such an account
   * is NOT derived from the recovery phrase: it has to be backed up
   * separately, and restoring the phrase will not bring it back.
   */
  async importAccount(
    privateKey: string,
    password: string,
    options: { label?: string } = {},
  ): Promise<AccountEntry> {
    const key = normalizePrivateKey(privateKey);
    return this.withVault(password, (unlocked) => {
      const wallet = new Wallet(key);
      if (this.accounts.find(wallet.address)) {
        throw new VaultError(
          "duplicate",
          `${wallet.address} is already one of this wallet's accounts.`,
        );
      }
      const simple = unlocked.simpleKeyring(true);
      if (!simple.privateKeys.includes(key)) simple.privateKeys.push(key);
      unlocked.save();
      return this.accounts.add(
        {
          address: wallet.address,
          label: cleanLabel(options.label, "imported key"),
          source: "imported",
          createdAt: Date.now(),
        },
        { select: true },
      );
    });
  }

  /**
   * Stop offering an account. An imported key is deleted from the vault,
   * which is irreversible without that key's own backup; an HD account stays
   * derivable from the recovery phrase but its index is not reissued.
   */
  async removeAccount(address: string, password: string): Promise<AccountEntry> {
    const entry = this.accounts.find(address);
    if (!entry) {
      throw new VaultError("unknown_account", `${address} is not one of this wallet's accounts`);
    }
    if (entry.source === "hd") return this.accounts.remove(entry.address);
    return this.withVault(password, (unlocked) => {
      const simple = unlocked.simpleKeyring(false);
      const wanted = entry.address.toLowerCase();
      simple.privateKeys = simple.privateKeys.filter(
        (key) => new Wallet(key).address.toLowerCase() !== wanted,
      );
      // Metadata first: if the re-seal fails the account is still listed and
      // still signable, which is safer than a listed account with no key.
      const removed = this.accounts.remove(entry.address);
      unlocked.save();
      return removed;
    });
  }

  /**
   * Verify the old password, then re-encrypt the complete vault under a new
   * one in a single atomic write. Addresses do not change and nothing is
   * broadcast.
   */
  async changePassword(oldPassword: string, newPassword: string): Promise<void> {
    assertPassword(newPassword);
    this.requireSetup();
    const demo = this.demoVault();
    const waiting = demo ? 0 : remainingLockoutMs(this.lockout);
    if (waiting > 0) {
      throw new VaultError(
        "locked_out",
        `Too many wrong passwords. Try again in ${describeWait(waiting)}.`,
      );
    }
    try {
      rekeyVaultFile(this.vault, oldPassword, newPassword, this.env);
    } catch (error) {
      if (error instanceof VaultError && error.code === "bad_password" && !demo) {
        recordFailure(this.lockout);
      }
      throw error;
    }
    if (!demo) clearLockout(this.lockout);
  }

  /**
   * The recovery phrase, for an offline backup. Caller must have taken a
   * fresh password and its own typed confirmation; it is never returned to a
   * model, a tool result or a log.
   */
  async exportRecoveryPhrase(password: string): Promise<string> {
    return this.withVault(password, (unlocked) => unlocked.hdKeyring().mnemonic);
  }

  // ---------------------------------------------------------------- signing

  /**
   * Sign exactly the transaction the user approved.
   *
   * `final` is the transaction as it stands after the last re-check: same
   * account, chain, destination, value and calldata as the approval, a nonce
   * that has just been assigned, and fees that must sit inside the approved
   * bound. Anything else is refused before a key is touched.
   */
  async signTransaction(
    approved: ApprovedRequest,
    final: {
      request: Extract<SigningRequest, { kind: "transaction" }>;
      nonce: number;
      type?: number;
    },
    password: string,
  ): Promise<SignedTransaction> {
    if (approved.request.kind !== "transaction") throw new PayloadMismatchError("kind");
    assertImmutableMatch(approved, final.request);
    const fee = withinFeeBound(final.request.feeBound, approved.request.feeBound);
    if (!fee.ok) throw new PayloadMismatchError(fee.exceeded ?? "fee");

    return this.withVault(password, async (unlocked) => {
      const key = unlocked.privateKeyFor(final.request.account);
      const wallet = new Wallet(key);
      const unsigned = {
        type: final.type ?? 2,
        chainId: final.request.chainId,
        to: getAddress(final.request.to),
        value: final.request.value,
        data: final.request.data,
        nonce: final.nonce,
        gasLimit: final.request.feeBound.gasLimit,
        maxFeePerGas: final.request.feeBound.maxFeePerGas,
        maxPriorityFeePerGas: final.request.feeBound.maxPriorityFeePerGas,
      };
      const raw = await wallet.signTransaction(unsigned);
      // Parse the bytes back and compare. This is the TOCTOU kill: whatever
      // happened between approval and here, the thing about to be broadcast
      // is the thing that was approved, or nothing is.
      const parsed = Transaction.from(raw);
      const mismatch = signedMismatch(parsed, unsigned);
      if (mismatch) throw new PayloadMismatchError(mismatch);
      if ((parsed.from ?? "").toLowerCase() !== getAddress(final.request.account).toLowerCase()) {
        throw new PayloadMismatchError("from");
      }
      return { raw, hash: parsed.hash!, nonce: final.nonce, from: parsed.from! };
    });
  }

  /**
   * Sign a contract creation (no `to`). Separate from `signTransaction`
   * because a creation has no destination to bind; everything else - account,
   * chain, calldata, value, nonce and the fee bound - is bound the same way.
   */
  async signDeployment(
    approved: ApprovedRequest,
    final: { nonce: number; data: string; value: bigint },
    password: string,
  ): Promise<string> {
    if (approved.request.kind !== "transaction") throw new PayloadMismatchError("kind");
    const request = approved.request;
    if (final.data.toLowerCase() !== request.data.toLowerCase()) throw new PayloadMismatchError("data");
    if (final.value !== request.value) throw new PayloadMismatchError("value");
    return this.withVault(password, async (unlocked) => {
      const wallet = new Wallet(unlocked.privateKeyFor(request.account));
      const raw = await wallet.signTransaction({
        type: 2,
        chainId: request.chainId,
        to: null,
        value: final.value,
        data: final.data,
        nonce: final.nonce,
        gasLimit: request.feeBound.gasLimit,
        maxFeePerGas: request.feeBound.maxFeePerGas,
        maxPriorityFeePerGas: request.feeBound.maxPriorityFeePerGas,
      });
      const parsed = Transaction.from(raw);
      if (parsed.to !== null) throw new PayloadMismatchError("to");
      if (parsed.nonce !== final.nonce) throw new PayloadMismatchError("nonce");
      if ((parsed.data ?? "0x").toLowerCase() !== final.data.toLowerCase()) {
        throw new PayloadMismatchError("data");
      }
      return raw;
    });
  }

  /**
   * Hand out one account's raw private key. Available only under the `test`
   * capability profile, for local tooling that has to give a key to a third
   * party library (the x402 facilitator is the only current case) and for
   * test fixtures. No release entry point can reach this: the profile is
   * fixed to "release" before any of them loads a module.
   */
  async exportPrivateKey(address: string, password: string): Promise<string> {
    assertTestProfile("exporting a raw private key from the vault");
    return this.withVault(password, (unlocked) => unlocked.privateKeyFor(address));
  }

  /** Sign exactly the approved message bytes (EIP-191). */
  async signMessage(approved: ApprovedRequest, password: string): Promise<string> {
    if (approved.request.kind !== "message") throw new PayloadMismatchError("kind");
    const request = approved.request;
    assertImmutableMatch(approved, request);
    return this.withVault(password, async (unlocked) => {
      const wallet = new Wallet(unlocked.privateKeyFor(request.account));
      return wallet.signMessage(Buffer.from(request.message.slice(2), "hex"));
    });
  }

  /**
   * Sign exactly the approved EIP-712 digest. The digest is what the user's
   * approval committed to, so the structured payload is re-hashed by the
   * caller and compared here before a key is touched.
   */
  async signTypedData(
    approved: ApprovedRequest,
    final: { digest: string; domain: Record<string, unknown>; types: Record<string, Array<{ name: string; type: string }>>; message: Record<string, unknown> },
    password: string,
  ): Promise<string> {
    if (approved.request.kind !== "typed_data") throw new PayloadMismatchError("kind");
    const request = approved.request;
    // Re-hash the structured payload here rather than believing `final.digest`.
    // A caller that passed the approved digest alongside a changed message
    // would otherwise get the changed message signed.
    const recomputed = typedDataDigest(final.domain, final.types, final.message);
    if (recomputed.toLowerCase() !== request.digest.toLowerCase()) {
      throw new PayloadMismatchError("typedDataDigest");
    }
    assertImmutableMatch(approved, request);
    return this.withVault(password, async (unlocked) => {
      const wallet = new Wallet(unlocked.privateKeyFor(request.account));
      const { EIP712Domain: _ignored, ...types } = final.types;
      const signature = await wallet.signTypedData(final.domain as never, types, final.message);
      return signature;
    });
  }

  /**
   * Sign an EIP-7702 authorization tuple for the approved implementation.
   * Returns the signature parts only; the caller assembles the type-4
   * transaction and sends it back through `signTransaction`.
   */
  async signAuthorization<T>(
    approved: ApprovedRequest,
    password: string,
    sign: (key: SigningKey) => T,
  ): Promise<T> {
    if (approved.request.kind !== "authorization") throw new PayloadMismatchError("kind");
    const request = approved.request;
    assertImmutableMatch(approved, request);
    return this.withVault(password, (unlocked) => sign(new SigningKey(unlocked.privateKeyFor(request.account))));
  }

  /**
   * Run `fn` with the shielded signer's secret: a random 32-byte value kept
   * INSIDE the encrypted vault, which the Railgun signer uses as its
   * passphrase.
   *
   * This is the keyring model (MetaMask keeps keyrings in the vault; Railway
   * Wallet derives the Railgun DB key from the app password): the human only
   * ever has one wallet password, it unlocks the vault, and the vault yields
   * this secret. Because the secret is stored, not derived from the password,
   * `changePassword` re-encrypts the vault and the shielded data needs no
   * re-keying - and the OLD password stops opening shielded funds the moment
   * the vault is re-encrypted.
   *
   * The engine needs its key resident to load a wallet and scan balances, so
   * the signer may stay unlocked for a session (idle-locked). Every shielded
   * operation that produces a signature still asks for the password again.
   */
  async withShieldedSecret<T>(password: string, fn: (secret: string) => Promise<T> | T): Promise<T> {
    return this.withVault(password, async (unlocked) => fn(unlocked.shieldedSecret()));
  }

  /** The recovery phrase, for the Railgun SDK's own wallet import. */
  async withRecoveryPhrase<T>(password: string, fn: (phrase: string) => Promise<T> | T): Promise<T> {
    return this.withVault(password, async (unlocked) => fn(unlocked.hdKeyring().mnemonic));
  }

  /**
   * Both shielded setup inputs in one unlock: the recovery phrase the Railgun
   * wallet is derived from, and the secret it is encrypted under.
   */
  async withShieldedSetup<T>(
    password: string,
    fn: (material: { phrase: string; secret: string }) => Promise<T> | T,
  ): Promise<T> {
    return this.withVault(password, async (unlocked) =>
      fn({ phrase: unlocked.hdKeyring().mnemonic, secret: unlocked.shieldedSecret() }),
    );
  }

  /**
   * Rebuild `wallets.json` from the vault after it was lost. Every HD index
   * the vault knows about, plus every imported key, with default labels.
   */
  async rebuildAccounts(password: string): Promise<AccountEntry[]> {
    return this.withVault(password, (unlocked) => {
      const now = Date.now();
      const entries: AccountEntry[] = [];
      const hd = unlocked.findHdKeyring();
      if (hd) {
        for (const index of [...hd.accounts].sort((a, b) => a - b)) {
          const wallet = HDNodeWallet.fromPhrase(hd.mnemonic, undefined, `${hd.hdPath}/${index}`);
          entries.push({
            address: wallet.address,
            label: index === 0 ? "main" : `account ${index}`,
            source: "hd",
            index,
            createdAt: now,
          });
        }
      }
      const simple = unlocked.findSimpleKeyring();
      for (const key of simple?.privateKeys ?? []) {
        entries.push({
          address: new Wallet(key).address,
          label: "imported key",
          source: "imported",
          createdAt: now,
        });
      }
      const previous = this.accounts.read();
      const selected = entries.some((entry) => entry.address === previous.selected)
        ? previous.selected
        : entries[0]?.address;
      this.accounts.replace(entries, selected);
      return entries;
    });
  }
}

/**
 * A decrypted vault, alive only inside `withVault`. Holds the keyrings and
 * the derived keys; `dispose()` wipes them.
 */
class Unlocked {
  private readonly path: string;
  private session: ReturnType<typeof openVaultFile> | undefined;

  constructor(path: string, session: ReturnType<typeof openVaultFile>) {
    this.path = path;
    this.session = session;
  }

  private get live(): ReturnType<typeof openVaultFile> {
    if (!this.session) throw new Error("the vault session is already closed");
    return this.session;
  }

  findHdKeyring(): HdKeyring | undefined {
    return this.live.data.keyrings.find((keyring): keyring is HdKeyring => keyring.type === "HD Key Tree");
  }

  hdKeyring(): HdKeyring {
    const keyring = this.findHdKeyring();
    if (!keyring || typeof keyring.mnemonic !== "string" || !keyring.mnemonic) {
      throw new VaultError(
        "no_phrase",
        "This vault holds no recovery phrase. Imported-key accounts cannot derive new accounts; restore a recovery phrase first.",
      );
    }
    if (!Array.isArray(keyring.accounts)) keyring.accounts = [0];
    return keyring;
  }

  findSimpleKeyring(): SimpleKeyring | undefined {
    return this.live.data.keyrings.find(
      (keyring): keyring is SimpleKeyring => keyring.type === "Simple Key Pair",
    );
  }

  simpleKeyring(createIfMissing: boolean): SimpleKeyring {
    let keyring = this.findSimpleKeyring();
    if (!keyring) {
      if (!createIfMissing) {
        throw new VaultError("corrupt", "This vault holds no imported keys.");
      }
      keyring = { type: "Simple Key Pair", privateKeys: [] };
      this.live.data.keyrings.push(keyring);
    }
    if (!Array.isArray(keyring.privateKeys)) keyring.privateKeys = [];
    return keyring;
  }

  /**
   * The key for one address. Never leaves `VaultService`: callers get a
   * signature. The derived address is always checked against the request, so
   * a tampered `wallets.json` cannot make another key sign.
   */
  privateKeyFor(address: string): string {
    const wanted = getAddress(address);
    const hd = this.findHdKeyring();
    if (hd?.mnemonic) {
      for (const index of hd.accounts ?? []) {
        const wallet = HDNodeWallet.fromPhrase(hd.mnemonic, undefined, `${hd.hdPath}/${index}`);
        if (wallet.address === wanted) return wallet.privateKey;
      }
    }
    for (const key of this.findSimpleKeyring()?.privateKeys ?? []) {
      if (new Wallet(key).address === wanted) return key;
    }
    throw new VaultError(
      "unknown_account",
      `This vault holds no key for ${wanted}; nothing was signed.`,
    );
  }

  /**
   * The shielded signer's secret, created on first use and saved into the
   * vault. Random, so it is independent of the password and survives
   * password changes untouched.
   */
  shieldedSecret(): string {
    const data = this.live.data;
    if (typeof data.shieldedSecret !== "string" || !/^[0-9a-f]{64}$/.test(data.shieldedSecret)) {
      data.shieldedSecret = cryptoRandomBytes(32).toString("hex");
      this.save();
    }
    return data.shieldedSecret;
  }

  save(): void {
    saveVaultFile(this.path, this.live.file, this.live.keys, this.live.data);
  }

  dispose(): void {
    const session = this.session;
    this.session = undefined;
    if (!session) return;
    wipe(session.keys);
    // Scrub the plaintext keyrings so a later heap snapshot has less to find.
    for (const keyring of session.data.keyrings) {
      if (keyring.type === "HD Key Tree") keyring.mnemonic = "";
      else keyring.privateKeys = [];
    }
    session.data.shieldedSecret = "";
  }
}

/** Compare everything except the nonce and the fee bound against the approval. */
function assertImmutableMatch(approved: ApprovedRequest, final: SigningRequest): void {
  const stripped = final.kind === "transaction" ? { ...final, nonce: undefined } : final;
  if (canonicalDigest(stripped) !== approved.digest) {
    throw new PayloadMismatchError(
      final.kind === "transaction" ? "account, chain, recipient, amount or calldata" : "payload",
    );
  }
}

function signedMismatch(
  parsed: Transaction,
  expected: {
    chainId: number;
    to: string;
    value: bigint;
    data: string;
    nonce: number;
    gasLimit: bigint;
    maxFeePerGas: bigint;
    maxPriorityFeePerGas: bigint;
  },
): string | undefined {
  if ((parsed.to ?? "").toLowerCase() !== expected.to.toLowerCase()) return "to";
  if ((parsed.value ?? 0n) !== expected.value) return "value";
  if ((parsed.data ?? "0x").toLowerCase() !== expected.data.toLowerCase()) return "data";
  if (parsed.chainId !== BigInt(expected.chainId)) return "chainId";
  if (parsed.nonce !== expected.nonce) return "nonce";
  if ((parsed.gasLimit ?? 0n) !== expected.gasLimit) return "gasLimit";
  if ((parsed.maxFeePerGas ?? 0n) !== expected.maxFeePerGas) return "maxFeePerGas";
  if ((parsed.maxPriorityFeePerGas ?? 0n) !== expected.maxPriorityFeePerGas) {
    return "maxPriorityFeePerGas";
  }
  return undefined;
}

/** Lowercase, single-spaced, BIP-39 valid. Throws on anything else. */
export function normalizePhrase(phrase: string): string {
  const normalized = phrase.trim().toLowerCase().split(/\s+/).join(" ");
  const words = normalized ? normalized.split(" ").length : 0;
  if (![12, 15, 18, 21, 24].includes(words) || !Mnemonic.isValidMnemonic(normalized)) {
    throw new VaultError(
      "bad_phrase",
      `That is not a valid recovery phrase (${words} words; expected 12, 15, 18, 21 or 24 BIP-39 words with a valid checksum).`,
    );
  }
  return normalized;
}

/** 0x-prefixed 32-byte hex key. Throws on anything else. */
export function normalizePrivateKey(key: string): string {
  const trimmed = key.trim();
  const hex = trimmed.startsWith("0x") || trimmed.startsWith("0X") ? trimmed.slice(2) : trimmed;
  if (!/^[0-9a-fA-F]{64}$/.test(hex) || /^0+$/.test(hex)) {
    throw new VaultError(
      "bad_key",
      "That is not a private key (expected 64 hex characters, optionally starting with 0x).",
    );
  }
  return `0x${hex.toLowerCase()}`;
}

/** One-time id for an approval and the password prompt that unlocks it. */
export function newRequestId(): string {
  return cryptoRandomBytes(16).toString("hex");
}
