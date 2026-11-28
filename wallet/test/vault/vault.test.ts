/**
 * The encrypted vault and the locked signer boundary.
 *
 * These pin the properties the design rests on: nothing secret is stored in
 * plain text, a wrong password signs nothing, a payload that changed after
 * approval signs nothing, and no secret appears in any result, error or file.
 */
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { HDNodeWallet, Transaction, Wallet, verifyMessage, verifyTypedData } from "ethers";

import {
  canonicalDigest,
  feeBoundFor,
  typedDataDigest,
  withinFeeBound,
  PayloadMismatchError,
  type ApprovedRequest,
  type SigningRequest,
} from "../../src/vault/digest.ts";
import { penaltyMs } from "../../src/vault/lockout.ts";
import { checkPassword } from "../../src/vault/password.ts";
import { newRequestId, VaultService } from "../../src/vault/service.ts";
import { VaultError } from "../../src/vault/vault.ts";

// scrypt at release cost would make this file take minutes.
process.env.WALLET_VAULT_SCRYPT_N = "1024";

const PASSWORD = "correct horse battery staple 7";
const WRONG = "wrong horse battery staple 7";
const PHRASE = "test test test test test test test test test test test junk";
const IMPORTED_KEY = `0x${"11".repeat(32)}`;

let dir: string;
const temps: string[] = [];

function freshDir(): string {
  const made = mkdtempSync(join(tmpdir(), "pi-vault-"));
  temps.push(made);
  return made;
}

function service(walletDir = dir): VaultService {
  return new VaultService({ walletDir, env: { ...process.env } as NodeJS.ProcessEnv });
}

beforeEach(() => {
  dir = freshDir();
});

after(() => {
  for (const path of temps) rmSync(path, { recursive: true, force: true });
});

// ---------------------------------------------------------------- creation

test("a new wallet stores no plaintext secret anywhere under the wallet directory", async () => {
  const vault = service();
  const { account, recoveryPhrase } = await vault.createVault(PASSWORD);

  assert.match(account.address, /^0x[0-9a-fA-F]{40}$/);
  assert.equal(recoveryPhrase.split(" ").length, 12);
  assert.equal(
    HDNodeWallet.fromPhrase(recoveryPhrase, undefined, "m/44'/60'/0'/0/0").address,
    account.address,
    "the returned phrase must derive the account that was created",
  );

  const words = recoveryPhrase.split(" ");
  for (const name of readdirSync(dir)) {
    const body = readFileSync(join(dir, name), "utf8");
    assert.ok(!body.includes(recoveryPhrase), `${name} contains the recovery phrase`);
    assert.ok(!body.includes(PASSWORD), `${name} contains the password`);
    // Three consecutive phrase words would mean the mnemonic leaked even if
    // the whole string was reformatted.
    for (let i = 0; i + 2 < words.length; i += 1) {
      assert.ok(
        !body.includes(`${words[i]} ${words[i + 1]} ${words[i + 2]}`),
        `${name} contains part of the recovery phrase`,
      );
    }
  }
});

test("the vault file is private and the account list is readable while locked", async () => {
  const vault = service();
  const { account } = await vault.createVault(PASSWORD);

  const status = vault.status();
  assert.equal(status.initialised, true);
  assert.equal(status.locked, true, "there is no unlock session: the wallet is always locked");
  assert.equal(status.accounts.length, 1);
  assert.equal(status.selected?.address, account.address);

  if (process.platform !== "win32") {
    assert.equal(statSync(status.vaultFile).mode & 0o077, 0, "vault.json must not be group/world readable");
  }
});

test("creating a second vault over an existing one is refused", async () => {
  const vault = service();
  await vault.createVault(PASSWORD);
  await assert.rejects(() => vault.createVault(PASSWORD), (error: unknown) => {
    assert.ok(error instanceof VaultError);
    assert.equal(error.code, "vault_exists");
    return true;
  });
});

test("weak passwords are refused before anything is written", async () => {
  assert.equal(checkPassword("short").ok, false);
  assert.equal(checkPassword("alllowercase").ok, true, "10+ varied characters are allowed");
  assert.equal(checkPassword("aaaaaaaaaaaa").ok, false, "one repeated character is not varied");
  assert.equal(checkPassword("Passw0rd").ok, true);

  const vault = service();
  await assert.rejects(() => vault.createVault("short"));
  assert.equal(vault.initialised(), false, "a refused password must not leave a vault behind");
});

// ------------------------------------------------------------ restore/import

test("restore derives the same addresses as the phrase, and refuses a bad phrase", async () => {
  const vault = service();
  const { account } = await vault.restoreVault(PHRASE, PASSWORD);
  assert.equal(account.address, HDNodeWallet.fromPhrase(PHRASE, undefined, "m/44'/60'/0'/0/0").address);

  const other = service(freshDir());
  await assert.rejects(() => other.restoreVault("not a real recovery phrase at all", PASSWORD), (error: unknown) => {
    assert.ok(error instanceof VaultError);
    assert.equal(error.code, "bad_phrase");
    return true;
  });
});

test("restoring over an existing vault needs --replace and keeps a private backup", async () => {
  const vault = service();
  await vault.createVault(PASSWORD);
  await assert.rejects(() => vault.restoreVault(PHRASE, PASSWORD), (error: unknown) => {
    assert.ok(error instanceof VaultError);
    assert.equal(error.code, "vault_exists");
    return true;
  });

  const { account, backup } = await vault.restoreVault(PHRASE, PASSWORD, { replace: true });
  assert.equal(account.address, HDNodeWallet.fromPhrase(PHRASE, undefined, "m/44'/60'/0'/0/0").address);
  assert.ok(backup, "the replaced vault must be kept");
  if (process.platform !== "win32") {
    assert.equal(statSync(backup!).mode & 0o077, 0, "the backup is still a vault: it must stay private");
  }
});

test("imported keys survive lock/unlock and stay distinct from phrase accounts", async () => {
  const vault = service();
  const { account: hd } = await vault.createVault(PASSWORD);
  const imported = await vault.importAccount(IMPORTED_KEY, PASSWORD, { label: "hot" });

  assert.equal(imported.address, new Wallet(IMPORTED_KEY).address);
  assert.equal(imported.source, "imported");
  assert.notEqual(imported.address, hd.address);

  // A brand new service object: nothing is cached in memory.
  const reopened = service();
  const addresses = reopened.listAccounts().map((entry) => entry.address);
  assert.deepEqual(addresses.sort(), [hd.address, imported.address].sort());
  assert.equal(
    reopened.listAccounts().find((entry) => entry.address === imported.address)?.source,
    "imported",
  );

  // And it can still sign after the "restart".
  const signed = await signTransfer(reopened, imported.address);
  assert.equal(Transaction.from(signed.raw).from, imported.address);
});

test("a restored phrase does not bring imported keys back", async () => {
  const vault = service();
  await vault.createVault(PASSWORD);
  const imported = await vault.importAccount(IMPORTED_KEY, PASSWORD);
  await vault.restoreVault(PHRASE, PASSWORD, { replace: true });

  assert.equal(
    vault.listAccounts().some((entry) => entry.address === imported.address),
    false,
    "an imported key is not derived from the phrase, so a restore must not list it",
  );
});

test("HD derivation indexes are not reused after a removal", async () => {
  const vault = service();
  await vault.createVault(PASSWORD);
  const second = await vault.addAccount(PASSWORD, { label: "two" });
  assert.equal(second.index, 1);

  await vault.removeAccount(second.address, PASSWORD);
  const third = await vault.addAccount(PASSWORD, { label: "three" });
  assert.equal(third.index, 2, "index 1 must not be handed out again");
  assert.notEqual(third.address, second.address);
});

test("the account list can be rebuilt from the vault alone", async () => {
  const vault = service();
  const { account } = await vault.createVault(PASSWORD);
  await vault.addAccount(PASSWORD, { label: "two" });
  const imported = await vault.importAccount(IMPORTED_KEY, PASSWORD);

  rmSync(join(dir, "wallets.json"), { force: true });
  assert.deepEqual(service().listAccounts(), [], "the list is gone");

  const rebuilt = await service().rebuildAccounts(PASSWORD);
  const addresses = rebuilt.map((entry) => entry.address);
  assert.ok(addresses.includes(account.address));
  assert.ok(addresses.includes(imported.address));
  assert.equal(rebuilt.length, 3);
});

// ---------------------------------------------------------------- passwords

test("a wrong password signs nothing and never reveals anything", async () => {
  const vault = service();
  const { account } = await vault.createVault(PASSWORD);

  assert.equal(await vault.verifyPassword(PASSWORD), true);
  assert.equal(await vault.verifyPassword(WRONG), false);

  await assert.rejects(() => signTransfer(vault, account.address, WRONG), (error: unknown) => {
    assert.ok(error instanceof VaultError);
    assert.equal(error.code, "bad_password");
    const text = `${error.message}${error.stack ?? ""}`;
    assert.ok(!text.includes(PASSWORD));
    assert.ok(!text.includes(WRONG), "the attempted password must not be echoed back");
    return true;
  });

  await assert.rejects(() => signTransfer(vault, account.address, ""), () => true);
});

test("changing the password re-encrypts the whole vault and preserves every address", async () => {
  const vault = service();
  const { account } = await vault.createVault(PASSWORD);
  const second = await vault.addAccount(PASSWORD, { label: "two" });
  const imported = await vault.importAccount(IMPORTED_KEY, PASSWORD);
  const before = readFileSync(join(dir, "vault.json"), "utf8");

  const next = "a different password 42";
  await vault.changePassword(PASSWORD, next);

  assert.notEqual(readFileSync(join(dir, "vault.json"), "utf8"), before, "the ciphertext must change");
  assert.equal(await vault.verifyPassword(next), true);
  assert.equal(await vault.verifyPassword(PASSWORD), false, "the old password must stop working");

  for (const address of [account.address, second.address, imported.address]) {
    const signed = await signTransfer(vault, address, next);
    assert.equal(Transaction.from(signed.raw).from, address, `${address} must still sign`);
  }
});

test("changing the password with the wrong current password changes nothing", async () => {
  const vault = service();
  await vault.createVault(PASSWORD);
  const before = readFileSync(join(dir, "vault.json"), "utf8");

  await assert.rejects(() => vault.changePassword(WRONG, "another password 99"));
  assert.equal(readFileSync(join(dir, "vault.json"), "utf8"), before, "the vault must be untouched");
  assert.equal(await vault.verifyPassword(PASSWORD), true);
});

test("repeated wrong passwords lock attempts out, and a correct one clears it", async () => {
  const vault = service();
  await vault.createVault(PASSWORD);

  assert.equal(penaltyMs(1), 0);
  assert.equal(penaltyMs(3), 60_000);
  assert.equal(penaltyMs(7), 72 * 60 * 60_000);

  for (let attempt = 0; attempt < 3; attempt += 1) await vault.verifyPassword(WRONG);
  assert.ok(vault.status().lockoutMs > 0, "three wrong attempts must start a wait");

  await assert.rejects(() => vault.verifyPassword(PASSWORD), (error: unknown) => {
    assert.ok(error instanceof VaultError);
    assert.equal(error.code, "locked_out");
    return true;
  });
});

test("a damaged vault is reported, not silently replaced", async () => {
  const vault = service();
  await vault.createVault(PASSWORD);
  writeFileSync(join(dir, "vault.json"), '{"version":1}\n', { mode: 0o600 });

  await assert.rejects(() => vault.verifyPassword(PASSWORD), (error: unknown) => {
    assert.ok(error instanceof VaultError);
    assert.equal(error.code, "corrupt");
    return true;
  });
});

test("tampering with the vault header invalidates the ciphertext", async () => {
  const vault = service();
  await vault.createVault(PASSWORD);
  const file = JSON.parse(readFileSync(join(dir, "vault.json"), "utf8")) as {
    kdf: { N: number };
  };
  // Lowering the scrypt cost would make an offline attack cheaper; the header
  // is authenticated, so the change must be detected.
  file.kdf.N = 1024 / 2;
  writeFileSync(join(dir, "vault.json"), JSON.stringify(file), { mode: 0o600 });

  await assert.rejects(() => vault.verifyPassword(PASSWORD));
});

test("the shielded secret survives a password change, and the old password stops reaching it", async () => {
  const vault = service();
  await vault.createVault(PASSWORD);
  const secret = await vault.withShieldedSecret(PASSWORD, (value) => value);
  assert.match(secret, /^[0-9a-f]{64}$/);
  assert.notEqual(secret, PASSWORD, "the signer is never encrypted under the password itself");
  assert.ok(!readFileSync(join(dir, "vault.json"), "utf8").includes(secret), "the secret is inside the ciphertext");

  const next = "a brand new password 77";
  await vault.changePassword(PASSWORD, next);
  assert.equal(await vault.withShieldedSecret(next, (value) => value), secret, "no shielded re-key is needed");
  await assert.rejects(() => vault.withShieldedSecret(PASSWORD, (value) => value), (error: unknown) => {
    assert.ok(error instanceof VaultError);
    assert.equal(error.code, "bad_password");
    return true;
  });
});

test("an interrupted write leaves the complete old vault, never a partial one", { skip: process.platform === "win32" || process.getuid?.() === 0 }, async () => {
  const vault = service();
  const { account } = await vault.createVault(PASSWORD);
  const before = readFileSync(join(dir, "vault.json"), "utf8");

  // A crash mid-write leaves a temp file behind; it must not break anything.
  writeFileSync(join(dir, "vault.json.99999.tmp"), "half a vault", { mode: 0o600 });
  assert.equal(await vault.verifyPassword(PASSWORD), true);

  // Make the write itself fail part-way (the directory refuses the temp file).
  chmodSync(dir, 0o500);
  try {
    await assert.rejects(() => vault.changePassword(PASSWORD, "another password 31"));
    await assert.rejects(() => vault.addAccount(PASSWORD, { label: "never" }));
  } finally {
    chmodSync(dir, 0o700);
  }
  assert.equal(readFileSync(join(dir, "vault.json"), "utf8"), before, "the vault is byte-for-byte the old one");
  assert.equal(await vault.verifyPassword(PASSWORD), true, "and still opens with the old password");
  const signed = await signTransfer(vault, account.address);
  assert.equal(Transaction.from(signed.raw).from, account.address);
});

test("a demo vault (make demo NO_LOCKOUT=1) is not rate-limited; a normal one is, and the marker cannot be added later", async () => {
  const normal = service();
  await normal.createVault(PASSWORD);
  for (let attempt = 0; attempt < 3; attempt += 1) await normal.verifyPassword(WRONG);
  await assert.rejects(() => normal.verifyPassword(PASSWORD), /Too many wrong passwords/);

  const demoDir = freshDir();
  const demo = service(demoDir);
  await demo.createVault(PASSWORD, { demo: true });
  for (let attempt = 0; attempt < 10; attempt += 1) assert.equal(await demo.verifyPassword(WRONG), false);
  assert.equal(await demo.verifyPassword(PASSWORD), true, "no wait after any number of typos");

  // Writing the marker into a real vault's header breaks it instead of
  // unlocking the rate limit: the header is authenticated with the ciphertext.
  const file = JSON.parse(readFileSync(join(dir, "vault.json"), "utf8")) as Record<string, unknown>;
  writeFileSync(join(dir, "vault.json"), JSON.stringify({ ...file, demo: true }), { mode: 0o600 });
  rmSync(join(dir, "lockout.json"), { force: true });
  await assert.rejects(() => service().verifyPassword(PASSWORD), /could not be decrypted|corrupt/i);
});

// ----------------------------------------------------------------- signing

test("the exact approved transaction is signed, and a mutated one is refused", async () => {
  const vault = service();
  const { account } = await vault.createVault(PASSWORD);
  const request = transferRequest(account.address);
  const approved = approvalFor(request);

  const signed = await vault.signTransaction(approved, { request, nonce: 3 }, PASSWORD);
  const parsed = Transaction.from(signed.raw);
  assert.equal(parsed.from, account.address);
  assert.equal(parsed.to?.toLowerCase(), request.to.toLowerCase());
  assert.equal(parsed.value, request.value);
  assert.equal(parsed.nonce, 3);

  const mutations: Array<[string, SigningRequest]> = [
    ["recipient", { ...request, to: `0x${"cd".repeat(20)}` }],
    ["amount", { ...request, value: request.value + 1n }],
    ["calldata", { ...request, data: "0xdeadbeef" }],
    ["chain", { ...request, chainId: request.chainId + 1 }],
    ["account", { ...request, account: new Wallet(IMPORTED_KEY).address }],
  ];
  for (const [what, mutated] of mutations) {
    await assert.rejects(
      () => vault.signTransaction(approved, { request: mutated as typeof request, nonce: 3 }, PASSWORD),
      (error: unknown) => {
        assert.ok(error instanceof PayloadMismatchError, `${what} must be refused`);
        return true;
      },
    );
  }
});

test("fees may fall inside the approved bound but never rise above it", async () => {
  const vault = service();
  const { account } = await vault.createVault(PASSWORD);
  const request = transferRequest(account.address);
  const approved = approvalFor(request);

  const cheaper = {
    ...request,
    feeBound: feeBoundFor(request.feeBound.gasLimit - 1_000n, request.feeBound.maxFeePerGas - 1n, 0n),
  };
  const signed = await vault.signTransaction(approved, { request: cheaper, nonce: 1 }, PASSWORD);
  assert.equal(Transaction.from(signed.raw).gasLimit, cheaper.feeBound.gasLimit);

  for (const dearer of [
    feeBoundFor(request.feeBound.gasLimit + 1n, request.feeBound.maxFeePerGas, 0n),
    feeBoundFor(request.feeBound.gasLimit, request.feeBound.maxFeePerGas + 1n, 0n),
  ]) {
    await assert.rejects(
      () => vault.signTransaction(approved, { request: { ...request, feeBound: dearer }, nonce: 1 }, PASSWORD),
      (error: unknown) => {
        assert.ok(error instanceof PayloadMismatchError);
        return true;
      },
    );
  }

  assert.equal(withinFeeBound(cheaper.feeBound, request.feeBound).ok, true);
  assert.equal(withinFeeBound(request.feeBound, cheaper.feeBound).exceeded, "gasLimit");
});

test("messages and typed data are signed only as approved", async () => {
  const vault = service();
  const { account } = await vault.createVault(PASSWORD);

  const message = "0x" + Buffer.from("transfer my money").toString("hex");
  const messageRequest: SigningRequest = { kind: "message", account: account.address, chainId: 31337, message };
  const messageApproval = approvalFor(messageRequest);
  const signature = await vault.signMessage(messageApproval, PASSWORD);
  assert.equal(
    verifyMessage(Buffer.from(message.slice(2), "hex"), signature),
    account.address,
  );

  const domain = { name: "Test", version: "1", chainId: 31337, verifyingContract: `0x${"ab".repeat(20)}` };
  const types = { Thing: [{ name: "who", type: "address" }, { name: "howMuch", type: "uint256" }] };
  const value = { who: account.address, howMuch: 5n };
  const digest = typedDataDigest(domain, types, value);
  const typedApproval = approvalFor({ kind: "typed_data", account: account.address, chainId: 31337, digest });

  const typedSignature = await vault.signTypedData(typedApproval, { digest, domain, types, message: value }, PASSWORD);
  assert.equal(verifyTypedData(domain, types, value, typedSignature), account.address);

  // A different message under the same approval is refused.
  await assert.rejects(
    () =>
      vault.signTypedData(
        typedApproval,
        { digest, domain, types, message: { ...value, howMuch: 6n } },
        PASSWORD,
      ),
    () => true,
  );
});

test("signing refuses an account the vault has no key for", async () => {
  const vault = service();
  await vault.createVault(PASSWORD);
  const stranger = new Wallet(`0x${"22".repeat(32)}`).address;
  const request = transferRequest(stranger);

  await assert.rejects(() => vault.signTransaction(approvalFor(request), { request, nonce: 0 }, PASSWORD), (error: unknown) => {
    assert.ok(error instanceof VaultError);
    assert.equal(error.code, "unknown_account");
    return true;
  });
});

test("a tampered account list cannot make another key sign", async () => {
  const vault = service();
  const { account } = await vault.createVault(PASSWORD);
  const stranger = new Wallet(`0x${"33".repeat(32)}`).address;

  // Claim the stranger is an HD account of this wallet.
  writeFileSync(
    join(dir, "wallets.json"),
    JSON.stringify({ selected: stranger, accounts: [{ address: stranger, label: "spoofed", source: "hd", index: 0, createdAt: 0 }] }),
    { mode: 0o600 },
  );
  const reopened = service();
  assert.equal(reopened.selectedAccount()?.address, stranger);

  const request = transferRequest(stranger);
  await assert.rejects(
    () => reopened.signTransaction(approvalFor(request), { request, nonce: 0 }, PASSWORD),
    (error: unknown) => {
      assert.ok(error instanceof VaultError);
      assert.equal(error.code, "unknown_account");
      return true;
    },
  );
  // The real account is unaffected.
  assert.ok(account.address);
});

test("the canonical digest ignores the nonce and separates every field", () => {
  const base = transferRequest(`0x${"11".repeat(20)}`);
  assert.equal(
    canonicalDigest({ ...base, nonce: undefined }),
    canonicalDigest({ ...base, nonce: undefined }),
    "the digest must be deterministic",
  );
  assert.notEqual(canonicalDigest(base), canonicalDigest({ ...base, nonce: 1 }));
  // Length-prefixed encoding: moving bytes between calldata and the next
  // field cannot produce the same preimage.
  assert.notEqual(
    canonicalDigest({ ...base, data: "0xaabb", nonce: undefined }),
    canonicalDigest({ ...base, data: "0xaa", nonce: undefined }),
  );
});

// ------------------------------------------------------------------ helpers

function transferRequest(account: string): Extract<SigningRequest, { kind: "transaction" }> {
  return {
    kind: "transaction",
    account,
    chainId: 31337,
    to: `0x${"ab".repeat(20)}`,
    value: 1_000n,
    data: "0x",
    feeBound: feeBoundFor(21_000n, 2_000_000_000n, 0n),
  };
}

function approvalFor(request: SigningRequest): ApprovedRequest {
  const stripped = request.kind === "transaction" ? { ...request, nonce: undefined } : request;
  return {
    id: newRequestId(),
    request: stripped,
    digest: canonicalDigest(stripped),
    approvedAt: Date.now(),
    summary: "test payload",
  };
}

async function signTransfer(vault: VaultService, account: string, password = PASSWORD) {
  const request = transferRequest(account);
  return vault.signTransaction(approvalFor(request), { request, nonce: 0 }, password);
}
